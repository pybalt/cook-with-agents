import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runGrillLoop } from "../loop/loop.js";
import type { LoopPorts } from "../loop/loop-ports.js";
import { loadSession, pathFor } from "../kitchen/state.js";
import type { GrillRunOptions, SessionState } from "../types/types.js";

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
    createCook: () => ({
      agentId: "mock-cook",
      async send() {
        return cookQueue.shift() ?? "implemented";
      },
      async cancelActiveRun() {},
      async close() {},
    }),
    runTests: () => ({
      exitCode: 0,
      stdout: "ok",
      stderr: "",
      combined: "ok",
    }),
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
    const options = makeBaseOptions(cwd, {} as LoopPorts);
    options.ports = createMockPorts(
      options,
      () => sessionRef ?? loadSession(options),
      ["VERDICT: PASS", "VERDICT: DONE"],
    );

    const exitCode = await runGrillLoop(options);
    assert(exitCode === 0, "PASS then DONE should exit 0");

    const loaded = loadSession(options);
    if (!loaded) {
      throw new Error("loop-mocked selfcheck failed: session should exist after run");
    }
    sessionRef = loaded;
    assert(loaded.phase === "done", "DONE should set phase to done");
    assert(loaded.sliceIndex === 1, "PASS should advance sliceIndex to 1 before DONE");

    const plan = readFileSync(pathFor(options, loaded.sessionId, "PLAN.md"), "utf8");
    assert(plan.includes("- [x] Step 0:"), "PASS should mark step 0 complete in PLAN");
    assert(plan.includes("(none — recipe complete)"), "DONE should finalize PLAN");
  });
}

async function runMissingVerdictSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd) => {
    let sessionRef: SessionState | null = null;
    const options = makeBaseOptions(cwd, {} as LoopPorts, {
      maxIterations: 1,
      maxFixAttemptsPerSlice: 0,
    });
    options.ports = createMockPorts(
      options,
      () => sessionRef ?? loadSession(options),
      ["review notes only"],
    );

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
    const options = makeBaseOptions(cwd, {} as LoopPorts);
    options.ports = createMockPorts(
      options,
      () => sessionRef ?? loadSession(options),
      [],
      ["BLOCKED: mock blocked"],
    );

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
  await runMissingVerdictSelfcheck();
  await runBlockedSelfcheck();
}

await runLoopMockedSelfcheck();
