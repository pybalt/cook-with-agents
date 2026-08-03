import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runForagerPool } from "../probe/forager-pool.js";
import type { ArtifactWriteResult } from "../probe/findings-format.js";
import {
  parseForageVerdict,
  type BurnerRunResult,
  type ForagerPoolPorts,
  type ForagerRunResult,
} from "../probe/probe-ports.js";
import type { ForagerSpec, ProbeSessionState } from "../types/probe.js";
import type { GrillConfig } from "../types/types.js";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`forager-pool selfcheck failed: ${message}`);
  }
}

function makeConfig(maxParallelForagers: number): GrillConfig {
  return {
    chef: { id: "test" },
    cook: { id: "test" },
    cwd: process.cwd(),
    kitchenDir: ".kitchen-forager-pool-selfcheck",
    testCommand: "true",
    testCommands: ["true"],
    platingCourses: [{ kind: "command", command: "true" }],
    maxIterations: 1,
    maxFixAttemptsPerSlice: 1,
    maxParallelSteps: 4,
    maxParallelForagers,
    maxTransportRetries: 3,
    persistExecutorSession: false,
    sessionTtlDays: 15,
    maxSessions: 10,
    apiKey: "test",
  };
}

function makeProbe(): ProbeSessionState {
  return {
    probeId: "20260729T055531Z-test",
    brief: "selfcheck brief",
    phase: "forage",
    sourceCheckoutPath: process.cwd(),
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function makeSpecs(count: number): ForagerSpec[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `angle-${index + 1}`,
    source: "codebase" as const,
    brief: `brief ${index + 1}`,
    refs: ["src/index.ts"],
  }));
}

function runParseForageVerdictSelfcheck(): void {
  assert(parseForageVerdict("noise\nFORAGE: DONE\n") === "DONE", "should parse DONE");
  assert(parseForageVerdict("FORAGE: blocked\nlater\nFORAGE: DONE") === "DONE", "last line wins");
  assert(parseForageVerdict("no verdict here") === null, "missing verdict is null");
}

function runImportBoundarySelfcheck(): void {
  const source = readFileSync(resolve(process.cwd(), "src/probe/forager-pool.ts"), "utf8");
  assert(!source.includes("../loop/"), "forager-pool must not import from src/loop/");
}

async function runConcurrencySelfcheck(): Promise<void> {
  let active = 0;
  let peak = 0;
  const config = makeConfig(2);
  const probe = makeProbe();
  const specs = makeSpecs(5);
  let writeCalls = 0;

  const ports: ForagerPoolPorts = {
    async runForager(): Promise<ForagerRunResult> {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise<void>((resolveDelay) => {
        setTimeout(resolveDelay, 20);
      });
      active -= 1;
      return {
        output: "FORAGE: DONE",
        reportBody: "# angle\nverdict: ok\nconfidence: high\n",
      };
    },
    async runBurner(): Promise<BurnerRunResult> {
      throw new Error("burner not expected in concurrency selfcheck");
    },
    writeAngleReport(_config, _probe, _angleId, body): ArtifactWriteResult {
      writeCalls += 1;
      return {
        path: "findings/angle.md",
        body,
        strippedFencedBlocks: 0,
        truncatedLines: 0,
        truncatedBytes: 0,
      };
    },
    logProbe() {},
  };

  const result = await runForagerPool(config, probe, specs, ports);
  assert(peak === 2, `peak concurrency should be 2, got ${peak}`);
  assert(result.completedAngleIds.length === 5, "all five angles should complete");
  assert(result.blockedAngleIds.length === 0, "no blocked angles expected");
  assert(writeCalls === 5, "pool must write each report through writeAngleReport");
}

async function runThrowIsolationSelfcheck(): Promise<void> {
  const config = makeConfig(4);
  const probe = makeProbe();
  const specs: ForagerSpec[] = [
    { id: "ok", source: "codebase", brief: "ok" },
    { id: "boom", source: "web", brief: "fail", queries: ["q"] },
    { id: "also-ok", source: "codebase", brief: "ok2" },
  ];
  const writeCalls: string[] = [];

  const ports: ForagerPoolPorts = {
    async runForager(input): Promise<ForagerRunResult> {
      if (input.spec.id === "boom") {
        throw new Error("transport blew up");
      }
      return {
        output: "FORAGE: DONE",
        reportBody: `# ${input.spec.id}\nverdict: ok\nconfidence: high\n`,
      };
    },
    async runBurner(): Promise<BurnerRunResult> {
      throw new Error("burner not expected");
    },
    writeAngleReport(_config, _probe, angleId, body): ArtifactWriteResult {
      writeCalls.push(angleId);
      return {
        path: `findings/${angleId}.md`,
        body,
        strippedFencedBlocks: 0,
        truncatedLines: 0,
        truncatedBytes: 0,
      };
    },
    logProbe() {},
  };

  const result = await runForagerPool(config, probe, specs, ports);
  assert(result.completedAngleIds.join(",") === "ok,also-ok", "siblings must still complete");
  assert(result.blockedAngleIds.join(",") === "boom", "thrown forager must be blocked");
  assert(
    (probe.blockedAngleIds ?? []).includes("boom"),
    "probe session should record blocked angle",
  );
  assert(writeCalls.join(",") === "ok,also-ok", "blocked angle must not write a report");
}

async function runMissingVerdictSelfcheck(): Promise<void> {
  const config = makeConfig(4);
  const probe = makeProbe();
  const specs: ForagerSpec[] = [{ id: "no-verdict", source: "codebase", brief: "x" }];
  let writeCalls = 0;

  const ports: ForagerPoolPorts = {
    async runForager(): Promise<ForagerRunResult> {
      return {
        output: "finished without a verdict line",
        reportBody: "# no-verdict\nverdict: maybe\n",
      };
    },
    async runBurner(): Promise<BurnerRunResult> {
      throw new Error("burner not expected");
    },
    writeAngleReport(): ArtifactWriteResult {
      writeCalls += 1;
      return {
        path: "findings/no-verdict.md",
        body: "report",
        strippedFencedBlocks: 0,
        truncatedLines: 0,
        truncatedBytes: 0,
      };
    },
    logProbe() {},
  };

  const result = await runForagerPool(config, probe, specs, ports);
  assert(result.blockedAngleIds.join(",") === "no-verdict", "missing FORAGE must block");
  assert(result.completedAngleIds.length === 0, "missing FORAGE must not complete");
  assert(writeCalls === 0, "blocked angle must not write through findings-format");
}

async function runBurnerDelegationSelfcheck(): Promise<void> {
  const config = makeConfig(4);
  const probe = makeProbe();
  const specs: ForagerSpec[] = [
    {
      id: "burner-1",
      source: "burner",
      brief: "b",
      hypothesis: "h",
      test: "npm test",
      maxIterations: 2,
    },
  ];
  let burnerCalls = 0;
  let writeCalls = 0;

  const ports: ForagerPoolPorts = {
    async runForager(): Promise<ForagerRunResult> {
      throw new Error("codebase forager should not run for burner angle");
    },
    async runBurner(input): Promise<BurnerRunResult> {
      burnerCalls += 1;
      assert(input.spec.id === "burner-1", "burner port should receive burner spec");
      return { reportBody: "# burner-1 [burner]\nhypothesis: h\nproposed: CONFIRMED\niterations: 1\n" };
    },
    writeAngleReport(_config, _probe, _angleId, body): ArtifactWriteResult {
      writeCalls += 1;
      return {
        path: "findings/burner-1.md",
        body,
        strippedFencedBlocks: 0,
        truncatedLines: 0,
        truncatedBytes: 0,
      };
    },
    logProbe() {},
  };

  const result = await runForagerPool(config, probe, specs, ports);
  assert(burnerCalls === 1, "burner angle must delegate to runBurner");
  assert(result.completedAngleIds.join(",") === "burner-1", "burner should complete");
  assert(writeCalls === 1, "burner report must pass through writeAngleReport");
}

function runDirectWriteBoundarySelfcheck(): void {
  const source = readFileSync(resolve(process.cwd(), "src/probe/forager-pool.ts"), "utf8");
  assert(!source.includes("writeFileSync"), "forager-pool must not write artifacts directly");
  assert(!source.includes("mkdirSync"), "forager-pool must not create artifact directories");
  assert(!source.includes("reset --hard"), "forager-pool must not destroy checkout with reset --hard");
  assert(!source.includes("clean -fd"), "forager-pool must not destroy checkout with git clean -fd");
  assert(
    source.includes("validateAngleReportBody(written.body"),
    "forager-pool must validate the post-strip written report body",
  );
  assert(
    source.includes("mutated source checkout — blocked without restoring user work"),
    "forager-pool must block on mutation without restoring user work",
  );
}

async function runForagerPoolSelfcheck(): Promise<void> {
  runParseForageVerdictSelfcheck();
  runImportBoundarySelfcheck();
  runDirectWriteBoundarySelfcheck();
  await runConcurrencySelfcheck();
  await runThrowIsolationSelfcheck();
  await runMissingVerdictSelfcheck();
  await runBurnerDelegationSelfcheck();
}

void runForagerPoolSelfcheck();
