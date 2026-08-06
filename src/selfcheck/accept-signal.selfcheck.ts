import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, parseArgs } from "../config/config.js";
import { runAcceptCommand } from "../cli/accept-cli.js";
import {
  buildMergeAcceptCommand,
  clearAcceptSignal,
  consumeMergeAcceptSignal,
  consumeReviewAcceptSignal,
  quoteShellArg,
  readAcceptSignal,
  writeAcceptSignal,
} from "../kitchen/accept-signal.js";
import { initSession, pathFor, writeCurrentSessionId } from "../kitchen/state.js";
import { createChefMergeAuditPorts } from "../loop/merge-audit.js";
import type { GrillConfig } from "../types/types.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`accept-signal selfcheck failed: ${message}`);
  }
}

function baseConfig(cwd: string): GrillConfig {
  return {
    chef: { id: "mock-chef" },
    cook: { id: "mock-cook" },
    cwd,
    kitchenDir: ".kitchen-accept",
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

function runQuoteSelfcheck(): void {
  assert(quoteShellArg("plain") === "plain", "plain arg needs no quotes");
  if (process.platform === "win32") {
    assert(quoteShellArg("a b").startsWith('"'), "windows spaces must quote");
  } else {
    assert(quoteShellArg("a b").startsWith("'"), "posix spaces must quote");
  }
}

function runParseArgsSelfcheck(): void {
  const parsed = parseArgs([
    "accept",
    "--cwd",
    ".",
    "--dish",
    "20260101T000000Z-aaaa",
    "merge",
    "--scope",
    "child",
    "--step",
    "alpha",
  ]);
  assert(parsed.command === "accept", "accept command");
  assert(parsed.acceptKind === "merge", "accept merge kind");
  assert(parsed.acceptScope === "child", "accept child scope");
  assert(parsed.acceptStepId === "alpha", "accept step");
  assert(parsed.dishId === "20260101T000000Z-aaaa", "accept dish id from --dish");

  const review = parseArgs(["accept", "review", "--verdict", "DONE"]);
  assert(review.acceptKind === "review", "accept review kind");
  assert(review.acceptVerdict === "DONE", "accept review verdict");

  const config = loadConfig([
    "accept",
    "merge",
    "--scope",
    "parent",
    "--cwd",
    process.cwd(),
  ]);
  assert(config.command === "accept", "loadConfig accept");
  assert(config.acceptKind === "merge", "loadConfig accept kind");
  assert(config.acceptScope === "parent", "loadConfig accept scope");
  assert(config.apiKey === "", "accept must not require API key");
}

async function runSignalAndMergeAuditSelfcheck(): Promise<void> {
  const cwd = mkdtempSync(join(tmpdir(), "cook-accept-"));
  try {
    const config = baseConfig(cwd);
    const session = initSession(config, "accept signal selfcheck");
    writeCurrentSessionId(config, session.sessionId);
    session.sourceCheckoutPath = cwd;
    session.parentWorktreePath = cwd;

    const cmd = buildMergeAcceptCommand({
      sourceCheckout: cwd,
      dishId: session.sessionId,
      scope: "child",
      stepId: "alpha",
    });
    assert(cmd.includes("accept"), "accept command should invoke accept");
    assert(cmd.includes("--scope"), "accept command should include scope");
    assert(cmd.includes("alpha"), "accept command should include step");

    writeAcceptSignal(config, session.sessionId, {
      kind: "merge",
      scope: "child",
      stepId: "alpha",
      verdict: "PASS",
      at: new Date().toISOString(),
    });
    const read = readAcceptSignal(config, session.sessionId);
    assert(read?.kind === "merge" && read.verdict === "PASS", "read accept signal");

    const mismatch = consumeMergeAcceptSignal(config, session.sessionId, "child", "beta");
    assert(mismatch === null, "mismatched step must not consume");
    assert(readAcceptSignal(config, session.sessionId) !== null, "signal remains after mismatch");

    const matched = consumeMergeAcceptSignal(config, session.sessionId, "child", "alpha");
    assert(matched?.verdict === "PASS", "matching step consumes");
    assert(readAcceptSignal(config, session.sessionId) === null, "signal cleared after consume");

    const exitCode = runAcceptCommand({
      ...config,
      command: "accept",
      resume: false,
      force: false,
      dryRun: false,
      dishId: session.sessionId,
      acceptKind: "merge",
      acceptScope: "child",
      acceptStepId: "alpha",
      spec: "",
    });
    assert(exitCode === 0, "runAcceptCommand should succeed");
    assert(
      readFileSync(pathFor(config, session.sessionId, "accept.json"), "utf8").includes("PASS"),
      "accept.json should be written",
    );

    clearAcceptSignal(config, session.sessionId);
    const portsText = createChefMergeAuditPorts(
      config,
      config,
      session,
      async () => {
        writeAcceptSignal(config, session.sessionId, {
          kind: "merge",
          scope: "child",
          stepId: "alpha",
          verdict: "PASS",
          at: new Date().toISOString(),
        });
        return "Looks good to merge, but I forgot the machine line.";
      },
    );
    const audit = await portsText.runChildMergeAudit("alpha");
    assert(audit.status === "verdict", "accept signal should yield verdict");
    assert(audit.status === "verdict" && audit.verdict === "PASS", "accept signal PASS");
    assert(audit.output.includes("Accept signal"), "output should note accept signal");
    assert(readAcceptSignal(config, session.sessionId) === null, "accept consumed after audit");

    writeAcceptSignal(config, session.sessionId, {
      kind: "review",
      verdict: "DONE",
      at: new Date().toISOString(),
    });
    const review = consumeReviewAcceptSignal(config, session.sessionId);
    assert(review?.verdict === "DONE", "review accept consume");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

runQuoteSelfcheck();
runParseArgsSelfcheck();
await runSignalAndMergeAuditSelfcheck();
console.log("accept-signal selfcheck passed");
