import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderFatalError } from "../agents/errors.js";
import { initSession } from "../kitchen/state.js";
import { createChefMergeAuditPorts } from "../loop/merge-audit.js";
import { parseMergeVerdict, stubParentMergeAudit } from "../loop/merge-audit-stub.js";
import type { GrillConfig } from "../types/types.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`merge-audit-verdict selfcheck failed: ${message}`);
  }
}

function baseConfig(cwd: string): GrillConfig {
  return {
    chef: { id: "mock-chef" },
    cook: { id: "mock-cook" },
    cwd,
    kitchenDir: ".kitchen-merge-audit",
    testCommand: "true",
    testCommands: ["true"],
    platingCourses: [{ kind: "command", command: "true" }],
    maxIterations: 1,
    maxFixAttemptsPerSlice: 1,
    maxParallelSteps: 1,
    maxTransportRetries: 3,
    persistExecutorSession: false,
    sessionTtlDays: 7,
    maxSessions: 10,
    apiKey: "",
  };
}

function runMergeAuditVerdictSelfcheck(): void {
  assert(parseMergeVerdict("noise\nMERGE: pass") === "PASS", "last line should win (case insensitive)");
  assert(parseMergeVerdict("MERGE: FIX\nmore\nMERGE: PASS") === "PASS", "last MERGE line is authoritative");
  assert(parseMergeVerdict("MERGE: rollback_rank") === "ROLLBACK_RANK", "rollback token should parse");
  assert(parseMergeVerdict("no verdict here") === null, "missing verdict must not parse as PASS");
  assert(parseMergeVerdict("MERGE: MAYBE") === null, "unknown token must not parse as PASS");
}

async function runParentStubWaveSelfcheck(): Promise<void> {
  const parentWave = await stubParentMergeAudit(["left", "right"]);
  assert(parentWave.status === "verdict", "parent stub should return verdict");
  assert(parentWave.output.includes("left, right"), "parent stub should list all wave step ids");
}

async function runMergeAuditFatalSelfcheck(): Promise<void> {
  const cwd = mkdtempSync(join(tmpdir(), "cook-merge-audit-fatal-"));
  try {
    const config = baseConfig(cwd);
    const session = initSession(config, "merge audit fatal selfcheck");
    const ports = createChefMergeAuditPorts(
      config,
      config,
      session,
      async () => {
        throw new ProviderFatalError("chef audit auth revoked");
      },
    );

    let thrown: unknown;
    try {
      await ports.runChildMergeAudit("step-a");
    } catch (err) {
      thrown = err;
    }
    assert(thrown instanceof ProviderFatalError, "merge audit must propagate ProviderFatalError");
    assert(
      session.phase !== "recovery",
      "provider-fatal merge audit must not enter recovery as transport exhaustion",
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

runMergeAuditVerdictSelfcheck();
await runParentStubWaveSelfcheck();
await runMergeAuditFatalSelfcheck();
console.log("merge-audit-verdict selfcheck passed");
