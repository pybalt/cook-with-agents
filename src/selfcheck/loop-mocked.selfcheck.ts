import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { RecoverableSessionError, ProviderFatalError } from "../agents/errors.js";
import { runGrillLoop } from "../loop/loop.js";
import type { LoopPorts } from "../loop/loop-ports.js";
import {
  initSession,
  loadSession,
  pathFor,
  saveSession,
  setCurrentRankStep,
  setCurrentRankStepIds,
} from "../kitchen/state.js";
import type { GrillRunOptions, SessionState } from "../types/types.js";
import type { RankWidth1Deps } from "../loop/rank-width1.js";
import {
  mergeAuditVerdictResult,
  stubChildMergeAudit,
  stubParentMergeAudit,
} from "../loop/merge-audit-stub.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`loop-mocked selfcheck failed: ${message}`);
  }
}

function mockPlanForSlice(sliceIndex: number): string {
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

function isReviewPrompt(prompt: string): boolean {
  return prompt.includes("You are the chef reviewing");
}

function initMockGitRepo(path: string): void {
  if (existsSync(join(path, ".git"))) {
    return;
  }
  mkdirSync(path, { recursive: true });
  const git = (args: string[]): void => {
    const result = spawnSync("git", args, {
      cwd: path,
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" },
    });
    if (result.status !== 0) {
      throw new Error(`loop-mocked selfcheck failed: git ${args.join(" ")}: ${result.stderr}`);
    }
  };
  git(["init"]);
  git(["config", "user.email", "loop-mock@example.com"]);
  git(["config", "user.name", "Loop Mock"]);
  writeFileSync(join(path, "README.md"), "mock parent\n");
  git(["add", "README.md"]);
  git(["commit", "-m", "mock parent init"]);
}

function createMockRankDeps(
  cwd: string,
  config: GrillRunOptions,
  tracker: { removedStepIds: string[]; mergeCallCount?: number },
): RankWidth1Deps {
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
        initMockGitRepo(parentPath);
        return { path: parentPath, branch: "parent" };
      },
      ensureChildWorktree: (_ctx, stepId) => {
        const { dishDir } = dishPaths();
        const path = join(dishDir, "trees", `step-${stepId}`);
        initMockGitRepo(path);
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

function makeBaseOptions(cwd: string, ports: LoopPorts, overrides?: Partial<GrillRunOptions>): GrillRunOptions {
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

function mockHarnessLock() {
  return {
    ownerToken: "mock",
    heartbeat() {},
    refreshHeartbeat() {},
    beginLongOperation(_staleThresholdMs?: number) {},
    endLongOperation() {},
    release() {},
  };
}

function createMockPorts(
  harnessConfig: GrillRunOptions,
  getSession: () => SessionState | null,
  reviews: string[],
  cookOutputs: string[] = ["implemented"],
  tracker: {
    lastCookCwd: string | null;
    lastTestCwd: string | null;
    planChefCwd: string | null;
    reviewChefCwd: string | null;
  },
): LoopPorts {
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
        writeFileSync(
          pathFor(harnessConfig, session.sessionId, "PLAN.md"),
          mockPlanForSlice(session.sliceIndex),
        );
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
      async cancelActiveRun() {},
      async close() {},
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
    acquireHarnessLock: () => mockHarnessLock(),
    installSignalHandlers: () => () => {},
  };
}

async function withTempHarness(
  fn: (cwd: string, cleanup: () => void) => Promise<void>,
): Promise<void> {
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
  } finally {
    cleanup();
  }
}

function makeTracker() {
  return {
    lastCookCwd: null as string | null,
    lastTestCwd: null as string | null,
    planChefCwd: null as string | null,
    reviewChefCwd: null as string | null,
  };
}

async function runPassThenDoneSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd) => {
    let sessionRef: SessionState | null = null;
    const tracker = makeTracker();
    const removed = { removedStepIds: [] as string[] };
    const options = makeBaseOptions(cwd, {} as LoopPorts);
    options.ports = createMockPorts(
      options,
      () => sessionRef ?? loadSession(options),
      ["VERDICT: PASS", "VERDICT: DONE"],
      ["implemented"],
      tracker,
    );
    options.rankWidth1Deps = createMockRankDeps(cwd, options, removed);

    const exitCode = await runGrillLoop(options);
    assert(exitCode === 0, "PASS then DONE should exit 0");

    const loaded = loadSession(options);
    if (!loaded) {
      throw new Error("loop-mocked selfcheck failed: session should exist after run");
    }
    sessionRef = loaded;
    assert(loaded.phase === "done", "DONE should set phase to done");
    assert(loaded.sliceIndex >= 1, "PASS should advance sliceIndex before DONE");
    assert(loaded.parentWorktreePath !== undefined, "parent worktree path should be set on open");
    assert(tracker.lastTestCwd === loaded.parentWorktreePath, "plating should use parent cwd");
    assert(
      tracker.planChefCwd === loaded.parentWorktreePath,
      "chef plan should use parent cwd",
    );
    const reviewPath = pathFor(options, loaded.sessionId, "REVIEW.md");
    assert(existsSync(reviewPath), "REVIEW should exist under source-checkout dish dir");
    const reviewBody = readFileSync(reviewPath, "utf8");
    assert(reviewBody.includes("VERDICT: DONE"), "DONE should write VERDICT: DONE to REVIEW");
    if (tracker.reviewChefCwd !== null) {
      assert(
        tracker.reviewChefCwd === loaded.parentWorktreePath,
        "chef review should use parent cwd when invoked",
      );
    }
    assert(
      tracker.lastCookCwd !== null && tracker.lastCookCwd !== loaded.parentWorktreePath,
      "cook should run in child cwd, not parent",
    );
    assert(removed.removedStepIds.includes("step-0"), "child worktree remove should be invoked");

    const planPath = pathFor(options, loaded.sessionId, "PLAN.md");
    assert(existsSync(planPath), "PLAN should exist under source-checkout dish dir");
    const plan = readFileSync(planPath, "utf8");
    assert(plan.includes("- [x] Step 0:"), "PASS should mark step 0 complete in PLAN");
    assert(plan.includes("(none — recipe complete)"), "DONE should finalize PLAN");
    const nestedPlan = join(
      loaded.parentWorktreePath!,
      options.kitchenDir,
      "dishes",
      loaded.sessionId,
      "PLAN.md",
    );
    const nestedReview = join(
      loaded.parentWorktreePath!,
      options.kitchenDir,
      "dishes",
      loaded.sessionId,
      "REVIEW.md",
    );
    assert(!existsSync(nestedPlan), "PLAN must not be written under parent worktree");
    assert(!existsSync(nestedReview), "REVIEW must not be written under parent worktree");
  });
}

async function runShutdownCancelsChildSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd) => {
    let sessionRef: SessionState | null = null;
    const tracker = makeTracker();
    const removed = { removedStepIds: [] as string[], mergeCallCount: 0 };
    let releaseSend!: () => void;
    const sendGate = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    let childCancelCalled = false;
    let childCloseCalled = false;
    let shutdownReady!: () => void;
    const sendEntered = new Promise<void>((resolve) => {
      shutdownReady = resolve;
    });

    const options = makeBaseOptions(cwd, {} as LoopPorts, {
      maxIterations: 2,
      maxFixAttemptsPerSlice: 0,
    });

    const basePorts = createMockPorts(
      options,
      () => sessionRef ?? loadSession(options),
      ["VERDICT: PASS"],
      ["implemented"],
      tracker,
    );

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
        return () => {};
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

async function runDryRunSkipsWorktreesSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd) => {
    const tracker = makeTracker();
    const removed = { removedStepIds: [] as string[] };
    const options = makeBaseOptions(cwd, {} as LoopPorts, { dryRun: true });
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

async function runMissingVerdictSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd) => {
    let sessionRef: SessionState | null = null;
    const tracker = makeTracker();
    const removed = { removedStepIds: [] as string[] };
    const options = makeBaseOptions(cwd, {} as LoopPorts, {
      maxIterations: 1,
      maxFixAttemptsPerSlice: 0,
    });
    options.ports = createMockPorts(
      options,
      () => sessionRef ?? loadSession(options),
      ["review notes only"],
      ["implemented"],
      tracker,
    );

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

async function runBlockedSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd) => {
    let sessionRef: SessionState | null = null;
    const tracker = makeTracker();
    const removed = { removedStepIds: [] as string[] };
    const options = makeBaseOptions(cwd, {} as LoopPorts);
    options.ports = createMockPorts(
      options,
      () => sessionRef ?? loadSession(options),
      [],
      ["BLOCKED: mock blocked"],
      tracker,
    );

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

async function runTransportExhaustionSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd) => {
    let sessionRef: SessionState | null = null;
    const tracker = makeTracker();
    const removed = { removedStepIds: [] as string[] };
    let sendCalls = 0;
    const options = makeBaseOptions(cwd, {} as LoopPorts, {
      maxTransportRetries: 2,
      maxIterations: 5,
    });
    const basePorts = createMockPorts(
      options,
      () => sessionRef ?? loadSession(options),
      ["VERDICT: PASS\n"],
      ["should not reach"],
      tracker,
    );
    options.ports = {
      ...basePorts,
      createCook: (params) => ({
        agentId: "mock-cook",
        async send() {
          tracker.lastCookCwd = params.config.cwd;
          sendCalls += 1;
          throw new RecoverableSessionError(`mock transport ${sendCalls}`);
        },
        async cancelActiveRun() {},
        async close() {},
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

async function runReviewFailThenPassSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd) => {
    let sessionRef: SessionState | null = null;
    const tracker = makeTracker();
    const cookCwds: string[] = [];
    const removed = { removedStepIds: [] as string[] };
    const options = makeBaseOptions(cwd, {} as LoopPorts);
    const cookOutputs = ["implemented", "implemented", "review fix applied"];
    const basePorts = createMockPorts(
      options,
      () => sessionRef ?? loadSession(options),
      ["VERDICT: PASS", "VERDICT: FAIL", "VERDICT: DONE"],
      cookOutputs,
      tracker,
    );
    options.ports = {
      ...basePorts,
      createCook: (params) => ({
        agentId: "mock-cook",
        async send() {
          cookCwds.push(params.config.cwd);
          tracker.lastCookCwd = params.config.cwd;
          return cookOutputs[cookCwds.length - 1] ?? "implemented";
        },
        async cancelActiveRun() {},
        async close() {},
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
    assert(
      cookCwds[2] === loaded.parentWorktreePath,
      "review fix cook must run on parent worktree, not child",
    );
    assert(
      cookCwds[0] !== loaded.parentWorktreePath && cookCwds[1] !== loaded.parentWorktreePath,
      "implement cooks must run in child worktrees",
    );
  });
}

async function runDryRunPlanFatalSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd) => {
    const tracker = makeTracker();
    const removed = { removedStepIds: [] as string[] };
    const options = makeBaseOptions(cwd, {} as LoopPorts, { dryRun: true });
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
    assert(
      (loaded.recoveryNotes ?? "").includes("Provider fatal during chef plan"),
      "dry-run plan provider-fatal should record recovery note",
    );
  });
}

async function runDriftedCurrentStepRepairSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd) => {
    let sessionRef: SessionState | null = null;
    const tracker = makeTracker();
    const removed = { removedStepIds: [] as string[] };
    let planChefCalls = 0;
    let cookSendCalls = 0;
    let sawReplanDuringRepair = false;

    const options = makeBaseOptions(cwd, {} as LoopPorts);
    options.ports = {
      runChef: async (cfg, prompt) => {
        if (!isReviewPrompt(prompt)) {
          tracker.planChefCwd = cfg.cwd;
          planChefCalls += 1;
          const session = sessionRef ?? loadSession(options);
          if (!session) {
            throw new Error("loop-mocked selfcheck failed: session missing during plan");
          }
          const plan =
            planChefCalls === 1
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
        async cancelActiveRun() {},
        async close() {},
      }),
      runTests: async (cfg) => {
        tracker.lastTestCwd = cfg.cwd;
        return { exitCode: 0, stdout: "ok", stderr: "", combined: "ok" };
      },
      acquireHarnessLock: () => mockHarnessLock(),
      installSignalHandlers: () => () => {},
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

function seedParentAuditRetrySession(options: GrillRunOptions): SessionState {
  const session = initSession(options, options.spec);
  session.phase = "recovery";
  session.recovery = {
    intent: "retry-parent-audit",
    cause: "transport",
    attempts: 1,
    madeProgress: false,
  };
  session.mergedRankStepIds = ["step-0"];
  session.childWorktreePaths = {};
  setCurrentRankStepIds(session, ["step-0"]);
  setCurrentRankStep(session, "step-0");
  saveSession(options, session);
  writeFileSync(pathFor(options, session.sessionId, "PLAN.md"), mockPlanForSlice(0));
  return session;
}

async function runParentAuditRetryPassSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd) => {
    let sessionRef: SessionState | null = null;
    const tracker = makeTracker();
    const removed = { removedStepIds: [] as string[] };
    const options = makeBaseOptions(cwd, {} as LoopPorts, { resume: true });
    const seeded = seedParentAuditRetrySession(options);
    const parentAuditCalls: Array<{ stepIds: readonly string[]; childPaths?: Record<string, string> }> = [];
    options.ports = createMockPorts(
      options,
      () => sessionRef ?? loadSession(options),
      ["VERDICT: DONE"],
      ["implemented"],
      tracker,
    );
    options.rankWidth1Deps = {
      ...createMockRankDeps(cwd, options, removed),
      mergeAudit: {
        runChildMergeAudit: stubChildMergeAudit,
        runParentMergeAudit: async (stepIds, childWorktreePaths) => {
          parentAuditCalls.push({ stepIds, childPaths: childWorktreePaths });
          return mergeAuditVerdictResult("PASS", "parent", "parent audit PASS");
        },
      },
    };

    const exitCode = await runGrillLoop(options);
    assert(exitCode === 0, "parent audit retry PASS should exit 0");
    assert(parentAuditCalls.length === 1, "parent audit should run exactly once");
    assert(
      parentAuditCalls[0]!.stepIds.join(",") === "step-0",
      "parent audit should receive the wave step ids",
    );

    const loaded = loadSession(options);
    if (!loaded) {
      throw new Error("loop-mocked selfcheck failed: session should exist after audit retry");
    }
    sessionRef = loaded;
    assert(loaded.phase === "done", "parent audit PASS should finish the dish");
    assert(loaded.recovery === undefined, "parent audit PASS should clear recovery");
    assert(
      tracker.lastTestCwd !== null && tracker.lastTestCwd === loaded.parentWorktreePath,
      "test cycle should run on the parent worktree after parent audit PASS",
    );

    const plan = readFileSync(pathFor(options, seeded.sessionId, "PLAN.md"), "utf8");
    assert(plan.includes("- [x] Step 0:"), "DONE after parent audit should mark the wave step complete");
  });
}

async function runParentAuditRetryFixThenPassSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd) => {
    let sessionRef: SessionState | null = null;
    const tracker = makeTracker();
    const removed = { removedStepIds: [] as string[] };
    const options = makeBaseOptions(cwd, {} as LoopPorts, { resume: true });
    const seeded = seedParentAuditRetrySession(options);
    const parentAuditCalls: string[][] = [];
    const cookSends: string[] = [];
    const basePorts = createMockPorts(
      options,
      () => sessionRef ?? loadSession(options),
      ["VERDICT: DONE"],
      ["parent fix applied"],
      tracker,
    );
    options.ports = {
      ...basePorts,
      createCook: (params) => {
        const inner = basePorts.createCook(params);
        return {
          agentId: inner.agentId,
          async send(prompt: string) {
            cookSends.push(prompt);
            const session = sessionRef ?? loadSession(options);
            if (
              session?.parentWorktreePath &&
              params.config.cwd === session.parentWorktreePath
            ) {
              writeFileSync(join(params.config.cwd, "audit-fix.txt"), "fixed\n");
            }
            return inner.send(prompt);
          },
          cancelActiveRun: () => inner.cancelActiveRun(),
          close: () => inner.close(),
        };
      },
    };
    options.rankWidth1Deps = {
      ...createMockRankDeps(cwd, options, removed),
      mergeAudit: {
        runChildMergeAudit: stubChildMergeAudit,
        runParentMergeAudit: async (stepIds) => {
          parentAuditCalls.push([...stepIds]);
          return parentAuditCalls.length === 1
            ? mergeAuditVerdictResult("FIX", "parent", "parent audit FIX")
            : mergeAuditVerdictResult("PASS", "parent", "parent audit PASS");
        },
      },
    };

    const exitCode = await runGrillLoop(options);
    assert(exitCode === 0, "parent audit retry FIX then PASS should exit 0");
    assert(parentAuditCalls.length === 2, "parent audit should be retried after the fix");
    assert(
      parentAuditCalls[0]!.join(",") === "step-0" && parentAuditCalls[1]!.join(",") === "step-0",
      "both parent audits should receive the wave step ids",
    );
    assert(cookSends.length === 1, "fix-on-parent cook should run exactly once");

    const loaded = loadSession(options);
    if (!loaded) {
      throw new Error("loop-mocked selfcheck failed: session should exist after audit retry fix");
    }
    sessionRef = loaded;
    assert(loaded.phase === "done", "FIX then PASS should finish the dish");
    assert(loaded.recovery === undefined, "FIX then PASS should clear recovery");
    assert(
      loaded.parentAuditFixAttempts === undefined,
      "parent audit fix attempts should reset after PASS",
    );
    assert(
      tracker.lastCookCwd === loaded.parentWorktreePath,
      "fix-on-parent cook should run in the parent worktree",
    );
    assert(
      tracker.lastTestCwd !== null && tracker.lastTestCwd === loaded.parentWorktreePath,
      "test cycle should run on the parent worktree after the retried audit PASSes",
    );

    const plan = readFileSync(pathFor(options, seeded.sessionId, "PLAN.md"), "utf8");
    assert(plan.includes("- [x] Step 0:"), "DONE after parent audit should mark the wave step complete");
  });
}

async function runCookReadyPlanSkipsChefSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd) => {
    let sessionRef: SessionState | null = null;
    const tracker = makeTracker();
    const removed = { removedStepIds: [] as string[] };
    const options = makeBaseOptions(cwd, {} as LoopPorts, {
      resume: true,
      maxTransportRetries: 0,
    });
    const session = initSession(options, options.spec);
    session.phase = "plan";
    saveSession(options, session);
    writeFileSync(pathFor(options, session.sessionId, "PLAN.md"), mockPlanForSlice(0));
    sessionRef = session;

    let planChefCalls = 0;
    const basePorts = createMockPorts(
      options,
      () => sessionRef ?? loadSession(options),
      ["VERDICT: DONE"],
      ["implemented"],
      tracker,
    );
    options.ports = {
      ...basePorts,
      runChef: async (cfg, prompt) => {
        if (!isReviewPrompt(prompt)) {
          planChefCalls += 1;
          throw new RecoverableSessionError("should not replan when PLAN is cook-ready");
        }
        return basePorts.runChef(cfg, prompt);
      },
    };
    options.rankWidth1Deps = createMockRankDeps(cwd, options, removed);

    const exitCode = await runGrillLoop(options);
    assert(exitCode === 0, "cook-ready PLAN skip should finish the dish");
    assert(planChefCalls === 0, "cook-ready PLAN must skip chef plan and not stall forever");

    const loaded = loadSession(options);
    if (!loaded) {
      throw new Error("loop-mocked selfcheck failed: session should exist after cook-ready skip");
    }
    sessionRef = loaded;
    assert(loaded.phase === "done", "cook-ready skip should reach done");
    assert(tracker.lastCookCwd !== null, "cooks should run after accepting cook-ready PLAN");
  });
}

async function runLoopMockedSelfcheck(): Promise<void> {
  await runPassThenDoneSelfcheck();
  await runDriftedCurrentStepRepairSelfcheck();
  await runReviewFailThenPassSelfcheck();
  await runDryRunSkipsWorktreesSelfcheck();
  await runDryRunPlanFatalSelfcheck();
  await runMissingVerdictSelfcheck();
  await runBlockedSelfcheck();
  await runShutdownCancelsChildSelfcheck();
  await runTransportExhaustionSelfcheck();
  await runCookReadyPlanSkipsChefSelfcheck();
  await runParentAuditRetryPassSelfcheck();
  await runParentAuditRetryFixThenPassSelfcheck();
}

await runLoopMockedSelfcheck();
