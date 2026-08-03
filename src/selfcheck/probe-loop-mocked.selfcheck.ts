import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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
  sandboxTouched: boolean;
};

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
  foragerBehavior: "done" | "blocked" = "done",
  synthesisVerdict: "DONE" | "BLOCKED" = "DONE",
): ProbeLoopPorts {
  const foragerPool: ForagerPoolPorts = {
    async runForager(input): Promise<ForagerRunResult> {
      tracker.foragerCalls.push(input.spec.id);
      if (foragerBehavior === "blocked") {
        return { output: "FORAGE: BLOCKED", reportBody: "" };
      }
      const body = `# ${input.spec.id} [${input.spec.source}]\nverdict: mocked\nconfidence: high\n`;
      return { output: "FORAGE: DONE", reportBody: body };
    },
    async runBurner(): Promise<BurnerRunResult> {
      if (foragerBehavior === "blocked") {
        throw new Error("blocked burner");
      }
      tracker.sandboxTouched = true;
      return {
        reportBody: "# burn-angle [burner]\nproposed: CONFIRMED\niterations: 1\n",
      };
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
    git: {
      run() {
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    },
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
        if (synthesisVerdict === "BLOCKED") {
          return "PROBE: BLOCKED";
        }
        writeFindings(config, probe, MOCK_FINDINGS);
        return "PROBE: DONE";
      }

      return "";
    },
    foragerPool,
    burnerSandbox,
    acquireHarnessLock: () => ({
      ownerToken: "mock-lock",
      heartbeat() {},
      release() {},
    }),
  };
}

function assertNoSandboxes(config: GrillConfig, probeId: string): void {
  const sandboxesPath = join(probeDir(config, probeId), "sandboxes");
  assert(!existsSync(sandboxesPath), "sandboxes directory should be absent after settle");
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
    const tracker: MockTracker = { foragerCalls: [], chefCalls: [], sandboxTouched: false };
    const ports = createMockPorts(config, () => loadCurrentProbe(config), tracker);
    const options = makeOptions(cwd, kitchenDir, ports);

    const exitCode = await runProbeLoop(options);
    assert(exitCode === 0, "mocked probe should exit 0");

    const probe = loadCurrentProbe(config);
    assert(probe?.phase === "done", "probe should reach done");
    assert(existsSync(probePathFor(config, probe!.probeId, "FINDINGS.md")), "FINDINGS.md should exist");
    assertNoSandboxes(config, probe!.probeId);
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
    writeAngleReport(config, probe, "code-angle", "# code-angle [codebase]\nverdict: kept\n");
    saveProbe(config, probe);

    const tracker: MockTracker = { foragerCalls: [], chefCalls: [], sandboxTouched: false };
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
    writeAngleReport(config, probe, "code-angle", "# code-angle\nverdict: ok\n");
    writeAngleReport(config, probe, "web-angle", "# web-angle\nverdict: ok\n");
    saveProbe(config, probe);

    const tracker: MockTracker = { foragerCalls: [], chefCalls: [], sandboxTouched: false };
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
    const tracker: MockTracker = { foragerCalls: [], chefCalls: [], sandboxTouched: false };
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
    assertNoSandboxes(config, probe!.probeId);
  });
}

async function runSynthesisBlockedSelfcheck(): Promise<void> {
  await withTempHarness(async (cwd, kitchenDir) => {
    const config = makeConfig(cwd, kitchenDir);
    const tracker: MockTracker = { foragerCalls: [], chefCalls: [], sandboxTouched: false };
    const ports = createMockPorts(config, () => loadCurrentProbe(config), tracker, "done", "BLOCKED");
    const exitCode = await runProbeLoop(makeOptions(cwd, kitchenDir, ports));

    assert(exitCode === 1, "PROBE: BLOCKED should exit 1");
    const probe = loadCurrentProbe(config);
    assert(probe?.phase === "failed", "probe should be failed after synthesis blocked");
    assertNoSandboxes(config, probe!.probeId);
  });
}

async function runImportBoundarySelfcheck(): Promise<void> {
  const source = readFileSync(resolve(process.cwd(), "src/probe/probe-loop.ts"), "utf8");
  assert(!source.includes("../loop/"), "probe-loop must not import from src/loop/");
}

async function runProbeLoopMockedSelfcheck(): Promise<void> {
  await runImportBoundarySelfcheck();
  await runFullMockPassSelfcheck();
  await runResumeForageSelfcheck();
  await runResumeSynthesizeSelfcheck();
  await runAllForagersBlockedSelfcheck();
  await runSynthesisBlockedSelfcheck();
}

await runProbeLoopMockedSelfcheck();
console.log("probe-loop-mocked selfcheck passed");
