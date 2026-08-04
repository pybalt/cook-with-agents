import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ProviderFatalError } from "../agents/errors.js";
import { HEARTBEAT_INTERVAL_MS } from "../kitchen/lock.js";
import { probeLayout } from "../kitchen/worktrees/layout.js";
import { removeSandboxWorktree } from "../kitchen/worktrees/index.js";
import type { ArtifactWriteResult } from "../probe/findings-format.js";
import { writeAngleReport, writeFindings } from "../probe/findings-format.js";
import {
  runProbeLoop,
  type ProbeLoopPorts,
} from "../probe/probe-loop.js";
import type {
  BurnerRunResult,
  ForagerPoolPorts,
  ForagerRunResult,
} from "../probe/probe-ports.js";
import {
  initProbe,
  loadProbe,
  probeDir,
  probePathFor,
  saveProbe,
} from "../probe/probe-state.js";
import type { ForagerSpec, ProbeSessionState } from "../types/probe.js";
import type { GrillConfig, GrillRunOptions } from "../types/types.js";
import type { BurnerSandboxPorts } from "../probe/burner-sandbox.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`probe-loop-mocked selfcheck failed: ${message}`);
  }
}

const MOCK_ANGLES = [
  "# Angles",
  "plan: 3 foragers (1 codebase, 1 web, 1 burner)",
  "",
  "## code-angle [codebase]",
  "brief: trace the entrypoint",
  "refs: src/index.ts",
  "",
  "## web-angle [web]",
  "brief: upstream sdk behavior",
  "queries: sdk docs, changelog",
  "",
  "## burn-angle [burner]",
  "brief: test a hypothesis",
  "hypothesis: the flag gates the path",
  "test: true",
  "max-iterations: 3",
  "",
].join("\n");

const MOCK_FINDINGS = [
  "# FINDINGS: mock-probe",
  "brief: mocked probe brief",
  "confidence: high",
  "",
  "## verdict",
  "mocked answer",
  "",
  "## evidence",
  "- fact — `src/index.ts:1`",
  "",
  "## next",
  "- cook: none",
  "- grill: none",
  "",
].join("\n");

function makeConfig(cwd: string, kitchenDir: string): GrillConfig {
  return {
    chef: { id: "mock-chef" },
    cook: { id: "mock-cook" },
    cwd,
    kitchenDir,
    testCommand: "true",
    testCommands: ["true"],
    platingCourses: [{ kind: "command", command: "true" }],
    maxIterations: 10,
    maxFixAttemptsPerSlice: 5,
    maxParallelSteps: 4,
    maxParallelForagers: 4,
    maxBurners: 2,
    maxBurnerIterations: 5,
    maxTransportRetries: 3,
    persistExecutorSession: false,
    sessionTtlDays: 15,
    maxSessions: 20,
    apiKey: "mock-api-key",
  };
}

function makeOptions(
  cwd: string,
  kitchenDir: string,
  ports: ProbeLoopPorts,
  overrides?: Partial<GrillRunOptions>,
): GrillRunOptions & { probePorts: ProbeLoopPorts } {
  return {
    ...makeConfig(cwd, kitchenDir),
    command: "investigate",
    resume: false,
    force: false,
    dryRun: false,
    spec: "why does the mocked probe pass",
    probePorts: ports,
    ...overrides,
  };
}

function isAnglesPrompt(prompt: string): boolean {
  return prompt.includes("You are the chef planning a read-only investigation");
}

function isSynthesizePrompt(prompt: string): boolean {
  return prompt.includes("You are the chef writing the single deliverable");
}

function isBurnerReviewPrompt(prompt: string): boolean {
  return prompt.includes("You are the chef reviewing one burner's experiment");
}

type MockTracker = {
  foragerCalls: string[];
  chefCalls: string[];
  synthesizePrompts: string[];
  sandboxTouched: boolean;
  createdSandboxPaths: string[];
  gitCalls: string[][];
  lockAcquireOptions: ({ takeoverStale?: boolean } | undefined)[];
  heartbeatCalls: number;
  releaseCalls: number;
};

function createTracker(): MockTracker {
  return {
    foragerCalls: [],
    chefCalls: [],
    synthesizePrompts: [],
    sandboxTouched: false,
    createdSandboxPaths: [],
    gitCalls: [],
    lockAcquireOptions: [],
    heartbeatCalls: 0,
    releaseCalls: 0,
  };
}

type ForagerBehavior = "done" | "blocked" | "fatal";
type SynthesisBehavior = "DONE" | "BLOCKED" | "EMPTY" | "DONE_WITHOUT_FILE_THEN_DONE";

function loadCurrentProbe(config: GrillConfig): ProbeSessionState {
  const probe = loadProbe(config);
  if (!probe) {
    throw new Error("probe-loop-mocked selfcheck failed: current probe missing");
  }
  return probe;
}

function createMockPorts(
  config: GrillConfig,
  getProbe: () => ProbeSessionState,
  tracker: MockTracker,
  foragerBehavior: ForagerBehavior = "done",
  synthesisBehavior: SynthesisBehavior = "DONE",
): ProbeLoopPorts {
  let synthesizeCallCount = 0;

  const mockGit: BurnerSandboxPorts["git"] = {
    run(...args: unknown[]) {
      const argv = args[0];
      tracker.gitCalls.push(Array.isArray(argv) ? argv.map(String) : []);
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  };

  const foragerPool: ForagerPoolPorts = {
    async runForager(input): Promise<ForagerRunResult> {
      tracker.foragerCalls.push(input.spec.id);
      if (foragerBehavior === "blocked") {
        return { output: "FORAGE: BLOCKED", reportBody: "" };
      }
      if (foragerBehavior === "fatal") {
        throw new ProviderFatalError("mock 401 unauthorized");
      }
      const body = `# ${input.spec.id} [${input.spec.source}]\nverdict: mocked\nconfidence: high\n`;
      return { output: "FORAGE: DONE", reportBody: body };
    },
    async runBurner(input): Promise<BurnerRunResult> {
      if (foragerBehavior === "blocked") {
        throw new Error("blocked burner");
      }
      tracker.sandboxTouched = true;
      const probeDirectory = probeDir(input.config, input.probe.probeId);
      const sandboxPath = probeLayout(probeDirectory, input.probe.probeId).childPath(input.spec.id);
      mkdirSync(sandboxPath, { recursive: true });
      tracker.createdSandboxPaths.push(sandboxPath);
      input.probe.sandboxPaths = {
        ...(input.probe.sandboxPaths ?? {}),
        [input.spec.id]: sandboxPath,
      };
      saveProbe(input.config, input.probe);
      try {
        return {
          reportBody:
            "# burn-angle [burner]\nhypothesis: the flag gates the path\nproposed: CONFIRMED\niterations: 1\n",
        };
      } finally {
        removeSandboxWorktree(
          input.probe.sourceCheckoutPath,
          probeDirectory,
          input.probe.probeId,
          input.spec.id,
          mockGit,
        );
        const remaining = { ...(input.probe.sandboxPaths ?? {}) };
        delete remaining[input.spec.id];
        input.probe.sandboxPaths = remaining;
        saveProbe(input.config, input.probe);
      }
    },
    writeAngleReport(
      cfg: GrillConfig,
      probe: ProbeSessionState,
      angleId: string,
      body: string,
    ): ArtifactWriteResult {
      return writeAngleReport(cfg, probe, angleId, body);
    },
    logProbe() {},
  };

  const burnerSandbox: BurnerSandboxPorts = {
    git: mockGit,
    runForager: foragerPool.runForager,
    runArgvCommand() {
      return { exitCode: 0, stdout: "ok", stderr: "", combined: "ok" };
    },
    logProbe() {},
  };

  return {
    async runChef(prompt: string): Promise<string> {
      tracker.chefCalls.push(prompt.slice(0, 40));
      const probe = getProbe();

      if (isAnglesPrompt(prompt)) {
        writeFileSync(probePathFor(config, probe.probeId, "ANGLES.md"), MOCK_ANGLES);
        return "ANGLES: READY";
      }

      if (isBurnerReviewPrompt(prompt)) {
        return "BURNER: CONFIRMED";
      }

      if (isSynthesizePrompt(prompt)) {
        synthesizeCallCount += 1;
        tracker.synthesizePrompts.push(prompt);
        if (synthesisBehavior === "BLOCKED") {
          return "PROBE: BLOCKED";
        }
        if (synthesisBehavior === "EMPTY") {
          return "";
        }
        if (synthesisBehavior === "DONE_WITHOUT_FILE_THEN_DONE" && synthesizeCallCount === 1) {
          return "PROBE: DONE";
        }
        writeFindings(config, probe, MOCK_FINDINGS);
        return "PROBE: DONE";
      }

      return "";
    },
    foragerPool,
    burnerSandbox,
    acquireHarnessLock: (_cfg, options) => {
      tracker.lockAcquireOptions.push(options);
      return {
        ownerToken: "mock-lock",
        heartbeat() {
          tracker.heartbeatCalls += 1;
        },
        refreshHeartbeat() {
          tracker.heartbeatCalls += 1;
        },
        beginLongOperation() {},
        endLongOperation() {},
        release() {
          tracker.releaseCalls += 1;
        },
      };
    },
  };
}

function assertSandboxesTornDown(config: GrillConfig, probeId: string, tracker: MockTracker): void {
  for (const sandboxPath of tracker.createdSandboxPaths) {
    assert(!existsSync(sandboxPath), `sandbox ${sandboxPath} should be torn down after settle`);
  }
  if (tracker.createdSandboxPaths.length > 0) {
    assert(
      tracker.gitCalls.some((argv) => argv.includes("worktree")),
      "sandbox teardown should shell out to git worktree",
    );
  }
  const sandboxesPath = join(probeDir(config, probeId), "sandboxes");
  const leftoverChildren = existsSync(sandboxesPath) ? readdirSync(sandboxesPath) : [];
  assert(
    leftoverChildren.length === 0,
    "sandboxes directory should have no leftover children after settle",
  );
}

async function withTempHarness(
  fn: (cwd: string, kitchenDir: string) => Promise<void>,
): Promise<void> {
  const cwd = mkdtempSync(join(tmpdir(), "grill-probe-loop-mock-"));
  const kitchenDir = ".kitchen-probe-loop-mock";
  try {
    await fn(cwd, kitchenDir);
  } finally {
    const harnessPath = resolve(cwd, kitchenDir);
    if (existsSync(harnessPath)) {
      rmSync(harnessPath, { recursive: true, force: true });
    }
    rmSync(cwd, { recursive: true, force: true });
  }
}

async function runFullMockPassSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd, kitchenDir) => {
    const config = makeConfig(cwd, kitchenDir);
    const tracker = createTracker();
    const ports = createMockPorts(config, () => loadCurrentProbe(config), tracker);
    const options = makeOptions(cwd, kitchenDir, ports);

    const exitCode = await runProbeLoop(options);
    assert(exitCode === 0, "mocked probe should exit 0");

    const probe = loadCurrentProbe(config);
    assert(probe?.phase === "done", "probe should reach done");
    assert(existsSync(probePathFor(config, probe!.probeId, "FINDINGS.md")), "FINDINGS.md should exist");
    assert(tracker.sandboxTouched, "burner should have exercised a sandbox");
    assert(tracker.createdSandboxPaths.length === 1, "burner sandbox should have been created");
    assertSandboxesTornDown(config, probe!.probeId, tracker);
    assert(
      Object.keys(probe!.sandboxPaths ?? {}).length === 0,
      "probe session should not keep sandbox paths after settle",
    );
    assert(tracker.foragerCalls.length >= 2, "foragers should have run");
  });
}

async function runResumeForageSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd, kitchenDir) => {
    const config = makeConfig(cwd, kitchenDir);
    const probe = initProbe(config, "resume forage brief");
    const specs: ForagerSpec[] = [
      { id: "code-angle", source: "codebase", brief: "one" },
      { id: "web-angle", source: "web", brief: "two", queries: ["q"] },
    ];
    probe.angles = specs;
    probe.phase = "forage";
    probe.completedAngleIds = ["code-angle"];
    writeAngleReport(config, probe, "code-angle", "# code-angle [codebase]\nverdict: kept\nconfidence: high\n");
    saveProbe(config, probe);

    const tracker = createTracker();
    const ports = createMockPorts(config, () => probe, tracker);
    const exitCode = await runProbeLoop(
      makeOptions(cwd, kitchenDir, ports, {
        resume: true,
        probeId: probe.probeId,
        spec: "",
      }),
    );

    assert(exitCode === 0, "resume forage should complete");
    assert(tracker.foragerCalls.length === 1, "only missing angle should forage");
    assert(tracker.foragerCalls[0] === "web-angle", "web-angle should be the only rerun");
    assert(tracker.chefCalls.every((call) => !call.includes("planning")), "chef should not replan");
  });
}

async function runResumeSynthesizeSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd, kitchenDir) => {
    const config = makeConfig(cwd, kitchenDir);
    const probe = initProbe(config, "resume synthesize brief");
    probe.angles = [
      { id: "code-angle", source: "codebase", brief: "one" },
      { id: "web-angle", source: "web", brief: "two", queries: ["q"] },
    ];
    probe.phase = "synthesize";
    probe.completedAngleIds = ["code-angle", "web-angle"];
    writeAngleReport(config, probe, "code-angle", "# code-angle\nverdict: ok\nconfidence: high\n");
    writeAngleReport(config, probe, "web-angle", "# web-angle\nverdict: ok\nconfidence: high\n");
    saveProbe(config, probe);

    const tracker = createTracker();
    const ports = createMockPorts(config, () => probe, tracker);
    const exitCode = await runProbeLoop(
      makeOptions(cwd, kitchenDir, ports, {
        resume: true,
        probeId: probe.probeId,
        spec: "",
      }),
    );

    assert(exitCode === 0, "resume synthesize should complete");
    assert(tracker.foragerCalls.length === 0, "synthesize resume must run zero foragers");
  });
}

async function runAllForagersBlockedSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd, kitchenDir) => {
    const config = makeConfig(cwd, kitchenDir);
    const tracker = createTracker();
    const ports = createMockPorts(config, () => loadCurrentProbe(config), tracker, "blocked");
    const exitCode = await runProbeLoop(makeOptions(cwd, kitchenDir, ports));

    assert(exitCode === 1, "all blocked foragers should exit 1");
    const probe = loadCurrentProbe(config);
    assert(probe?.phase === "failed", "probe should be failed");
    const sessionRaw = readFileSync(
      probePathFor(config, probe!.probeId, "session.json"),
      "utf8",
    );
    const session = JSON.parse(sessionRaw) as ProbeSessionState & { failureReason?: string };
    assert(
      session.failureReason === "every forager blocked",
      "failure reason should be stored in session state",
    );
    assertSandboxesTornDown(config, probe!.probeId, tracker);
  });
}

async function runSynthesisBlockedSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd, kitchenDir) => {
    const config = makeConfig(cwd, kitchenDir);
    const tracker = createTracker();
    const ports = createMockPorts(config, () => loadCurrentProbe(config), tracker, "done", "BLOCKED");
    const exitCode = await runProbeLoop(makeOptions(cwd, kitchenDir, ports));

    assert(exitCode === 1, "PROBE: BLOCKED should exit 1");
    const probe = loadCurrentProbe(config);
    assert(probe?.phase === "failed", "probe should be failed after synthesis blocked");
    assertSandboxesTornDown(config, probe!.probeId, tracker);
  });
}

async function runSynthesisReaskSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd, kitchenDir) => {
    const config = makeConfig(cwd, kitchenDir);
    const tracker = createTracker();
    const ports = createMockPorts(config, () => loadCurrentProbe(config), tracker, "done", "EMPTY");
    const exitCode = await runProbeLoop(makeOptions(cwd, kitchenDir, ports));

    assert(exitCode === 1, "synthesis without verdict should exit 1");
    const probe = loadCurrentProbe(config);
    assert(probe?.phase === "failed", "probe should fail after one synthesis re-ask, not reach done");
    assert(
      probe?.failureReason?.includes("missing the PROBE: DONE verdict line"),
      "failure reason should cite the missing verdict line",
    );
    assert(tracker.synthesizePrompts.length === 2, "synthesis should be re-asked exactly once");
    assert(
      tracker.synthesizePrompts[1]!.includes("previous synthesis attempt was rejected"),
      "synthesis re-ask prompt should include failure feedback",
    );
    assertSandboxesTornDown(config, probe!.probeId, tracker);
  });

  await withTempHarness(async (cwd, kitchenDir) => {
    const config = makeConfig(cwd, kitchenDir);
    const tracker = createTracker();
    const ports = createMockPorts(
      config,
      () => loadCurrentProbe(config),
      tracker,
      "done",
      "DONE_WITHOUT_FILE_THEN_DONE",
    );
    const exitCode = await runProbeLoop(makeOptions(cwd, kitchenDir, ports));

    assert(exitCode === 0, "synthesis should succeed after writing findings on re-ask");
    const probe = loadCurrentProbe(config);
    assert(probe?.phase === "done", "probe should reach done after re-ask writes findings");
    assert(tracker.synthesizePrompts.length === 2, "missing findings should trigger one re-ask");
    assert(
      tracker.synthesizePrompts[1]!.includes("empty findings"),
      "re-ask feedback should cite invalid findings",
    );
  });
}

async function runForagerFatalSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd, kitchenDir) => {
    const config = makeConfig(cwd, kitchenDir);
    const tracker = createTracker();
    const ports = createMockPorts(config, () => loadCurrentProbe(config), tracker, "fatal");
    const exitCode = await runProbeLoop(makeOptions(cwd, kitchenDir, ports));

    assert(exitCode === 1, "provider fatal forager should exit 1");
    const probe = loadCurrentProbe(config);
    assert(probe?.phase === "failed", "probe should fail on provider fatal");
    assert(
      probe?.failureReason?.includes("provider fatal"),
      "failure reason should cite provider fatal",
    );
    assert(
      (probe?.blockedAngleIds ?? []).length === 0,
      "provider fatal must not mark angles as blocked",
    );
  });
}

async function runLockHeartbeatSelfcheck(): Promise<void> {
  const armedIntervals: { callback: () => void; ms: number; unref: () => void }[] = [];
  const clearedHandles: unknown[] = [];
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;

  globalThis.setInterval = ((callback: (...args: never[]) => void, ms: number) => {
    const handle = { callback: callback as () => void, ms, unref: () => {} };
    armedIntervals.push(handle);
    return handle as unknown as NodeJS.Timeout;
  }) as unknown as typeof globalThis.setInterval;
  globalThis.clearInterval = ((handle: unknown) => {
    clearedHandles.push(handle);
  }) as unknown as typeof globalThis.clearInterval;

  try {
    await withTempHarness(async (cwd, kitchenDir) => {
      const config = makeConfig(cwd, kitchenDir);
      const tracker = createTracker();
      const ports = createMockPorts(config, () => loadCurrentProbe(config), tracker);
      const exitCode = await runProbeLoop(makeOptions(cwd, kitchenDir, ports));

      assert(exitCode === 0, "lock heartbeat run should exit 0");
      assert(tracker.lockAcquireOptions.length === 1, "probe loop should acquire the lock once");
      assert(
        tracker.lockAcquireOptions[0]?.takeoverStale === false,
        "takeoverStale should default to false",
      );
      assert(tracker.releaseCalls === 1, "lock should be released exactly once");
    });

    await withTempHarness(async (cwd, kitchenDir) => {
      const config = makeConfig(cwd, kitchenDir);
      const tracker = createTracker();
      const ports = createMockPorts(config, () => loadCurrentProbe(config), tracker);
      const exitCode = await runProbeLoop(
        makeOptions(cwd, kitchenDir, ports, { takeoverStale: true }),
      );

      assert(exitCode === 0, "takeover-stale run should exit 0");
      assert(
        tracker.lockAcquireOptions[0]?.takeoverStale === true,
        "takeoverStale option should be plumbed to lock acquisition",
      );
    });
  } finally {
    globalThis.setInterval = originalSetInterval;
    globalThis.clearInterval = originalClearInterval;
  }

  assert(armedIntervals.length === 2, "each probe loop run should arm one heartbeat interval");
  for (const [index, handle] of armedIntervals.entries()) {
    assert(
      handle.ms === HEARTBEAT_INTERVAL_MS,
      `heartbeat interval ${index} should use HEARTBEAT_INTERVAL_MS`,
    );
    assert(
      clearedHandles.includes(handle),
      `heartbeat interval ${index} should be cleared via the finally`,
    );
  }
}

async function runHeartbeatCapabilitySelfcheck(): Promise<void> {
  const armed: (() => void)[] = [];
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;

  globalThis.setInterval = ((callback: (...args: never[]) => void) => {
    armed.push(callback as () => void);
    return { unref: () => {} } as unknown as NodeJS.Timeout;
  }) as unknown as typeof globalThis.setInterval;
  globalThis.clearInterval = (() => {}) as unknown as typeof globalThis.clearInterval;

  let tracker: MockTracker | null = null;
  try {
    await withTempHarness(async (cwd, kitchenDir) => {
      const config = makeConfig(cwd, kitchenDir);
      tracker = createTracker();
      const ports = createMockPorts(config, () => loadCurrentProbe(config), tracker);
      const exitCode = await runProbeLoop(makeOptions(cwd, kitchenDir, ports));
      assert(exitCode === 0, "heartbeat capability run should exit 0");
    });
  } finally {
    globalThis.setInterval = originalSetInterval;
    globalThis.clearInterval = originalClearInterval;
  }

  assert(armed.length === 1, "probe loop should arm one heartbeat interval callback");
  const heartbeatsBefore = tracker!.heartbeatCalls;
  armed[0]!();
  assert(
    tracker!.heartbeatCalls === heartbeatsBefore + 1,
    "armed interval callback should drive the acquired lock heartbeat",
  );
}

async function runImportBoundarySelfcheck(): Promise<void> {
  const source = readFileSync(resolve(process.cwd(), "src/probe/probe-loop.ts"), "utf8");
  const loopImport = /\bfrom\s+["']([^"']*\/loop\/[^"']+)["']/g;
  const allowedLoopImport = "../loop/signal-shutdown.js";
  for (const match of source.matchAll(loopImport)) {
    assert(
      match[1] === allowedLoopImport,
      `probe-loop must not import from src/loop/ (except ${allowedLoopImport}), found ${match[1]}`,
    );
  }
}

async function runProbeLoopMockedSelfcheck(): Promise<void> {
  await runImportBoundarySelfcheck();
  await runFullMockPassSelfcheck();
  await runResumeForageSelfcheck();
  await runResumeSynthesizeSelfcheck();
  await runAllForagersBlockedSelfcheck();
  await runSynthesisBlockedSelfcheck();
  await runSynthesisReaskSelfcheck();
  await runForagerFatalSelfcheck();
  await runLockHeartbeatSelfcheck();
  await runHeartbeatCapabilitySelfcheck();
}

await runProbeLoopMockedSelfcheck();
console.log("probe-loop-mocked selfcheck passed");
