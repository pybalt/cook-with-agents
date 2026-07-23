import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runGrillLoop } from "../loop/loop.js";
import type { LoopPorts } from "../loop/loop-ports.js";
import { loadSession, pathFor } from "../kitchen/state.js";
import type { GrillRunOptions, SessionState } from "../types/types.js";
import type { RankWidth1Deps } from "../loop/rank-width1.js";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`loop-mocked selfcheck failed: ${message}`);
  }
}

const MOCK_PLAN = [
  "# Plan",
  "- [ ] Step 0: mise en place",
  "- [ ] Step 1: sear the file",
  "",
  "## Current Step",
  "Step 0: mise en place",
  "",
].join("\n");

function isReviewPrompt(prompt: string): boolean {
  return prompt.includes("You are the chef reviewing");
}

function createMockRankDeps(
  cwd: string,
  config: GrillRunOptions,
  tracker: { removedStepIds: string[] },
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
      mergeChildIntoParent: () => {},
      removeChildWorktree: (_ctx, stepId) => {
        tracker.removedStepIds.push(stepId);
      },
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
    maxIterations: 10,
    maxFixAttemptsPerSlice: 5,
    maxParallelSteps: 4,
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

function createMockPorts(
  config: GrillRunOptions,
  getSession: () => SessionState | null,
  reviews: string[],
  cookOutputs: string[] = ["implemented"],
  tracker: { lastCookCwd: string | null; lastTestCwd: string | null },
): LoopPorts {
  const reviewQueue = [...reviews];
  const cookQueue = [...cookOutputs];
  let planWritten = false;

  return {
    runChef: async (cfg, prompt) => {
      if (!isReviewPrompt(prompt)) {
        const session = getSession() ?? loadSession(cfg);
        if (!session) {
          throw new Error("loop-mocked selfcheck failed: session missing during plan");
        }
        if (!planWritten) {
          writeFileSync(pathFor(cfg, session.sessionId, "PLAN.md"), MOCK_PLAN);
          planWritten = true;
        }
        return "planned";
      }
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
    runTests: (cfg) => {
      tracker.lastTestCwd = cfg.cwd;
      return {
        exitCode: 0,
        stdout: "ok",
        stderr: "",
        combined: "ok",
      };
    },
    acquireHarnessLock: () => ({ release() {} }),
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

async function runPassThenDoneSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd) => {
    let sessionRef: SessionState | null = null;
    const tracker = { lastCookCwd: null as string | null, lastTestCwd: null as string | null };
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
    assert(loaded.sliceIndex === 1, "PASS should advance sliceIndex to 1 before DONE");
    assert(loaded.parentWorktreePath !== undefined, "parent worktree path should be set on open");
    assert(tracker.lastTestCwd === loaded.parentWorktreePath, "plating should use parent cwd");
    assert(
      tracker.lastCookCwd !== null && tracker.lastCookCwd !== loaded.parentWorktreePath,
      "cook should run in child cwd, not parent",
    );
    assert(removed.removedStepIds.includes("step-0"), "child worktree remove should be invoked");

    const plan = readFileSync(pathFor(options, loaded.sessionId, "PLAN.md"), "utf8");
    assert(plan.includes("- [x] Step 0:"), "PASS should mark step 0 complete in PLAN");
    assert(plan.includes("(none — recipe complete)"), "DONE should finalize PLAN");
  });
}

async function runDryRunSkipsWorktreesSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd) => {
    const tracker = { lastCookCwd: null as string | null, lastTestCwd: null as string | null };
    const removed = { removedStepIds: [] as string[] };
    const options = makeBaseOptions(cwd, {} as LoopPorts, { dryRun: true });
    options.ports = createMockPorts(options, () => loadSession(options), [], [], tracker);
    options.rankWidth1Deps = createMockRankDeps(cwd, options, removed);

    const exitCode = await runGrillLoop(options);
    assert(exitCode === 0, "dry-run should exit 0");

    const loaded = loadSession(options);
    assert(loaded !== null, "dry-run should create session");
    assert(loaded.parentWorktreePath === undefined, "dry-run must not set parent worktree path");
    assert(removed.removedStepIds.length === 0, "dry-run must not remove child worktrees");
  });
}

async function runMissingVerdictSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd) => {
    let sessionRef: SessionState | null = null;
    const tracker = { lastCookCwd: null as string | null, lastTestCwd: null as string | null };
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
    const tracker = { lastCookCwd: null as string | null, lastTestCwd: null as string | null };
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

async function runLoopMockedSelfcheck(): Promise<void> {
  await runPassThenDoneSelfcheck();
  await runDryRunSkipsWorktreesSelfcheck();
  await runMissingVerdictSelfcheck();
  await runBlockedSelfcheck();
}

await runLoopMockedSelfcheck();
