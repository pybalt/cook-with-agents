import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { REDACTED_SECRET } from "../kitchen/secrets.js";
import {
  ARTIFACT_CAPS,
  enforceArtifactCaps,
  formatBlockedAnglesBlock,
  formatBurnerVerdictsBlock,
  validateAngleReportBody,
  validateFindingsBody,
  writeAngleReport,
  writeFindings,
} from "../probe/findings-format.js";
import type { BurnerOutcome, ProbeSessionState } from "../types/probe.js";
import type { GrillConfig } from "../types/types.js";

const FAKE_KEY = "sk-fake-cursor-api-key-for-selfcheck";
const PROBE_ID = "20260729T055531Z-cbed";
const ANGLE_ID = "rank-state";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`findings-format selfcheck failed: ${message}`);
  }
}

function makeConfig(cwd: string): GrillConfig {
  return {
    chef: { id: "test" },
    cook: { id: "test" },
    cwd,
    kitchenDir: ".kitchen-selfcheck-findings",
    testCommand: "true",
    testCommands: ["true"],
    platingCourses: [{ kind: "command", command: "true" }],
    maxIterations: 1,
    maxFixAttemptsPerSlice: 1,
    maxParallelSteps: 4,
    maxTransportRetries: 3,
    persistExecutorSession: true,
    sessionTtlDays: 15,
    maxSessions: 10,
    apiKey: FAKE_KEY,
  };
}

function makeProbe(): ProbeSessionState {
  return {
    probeId: PROBE_ID,
    brief: "test brief",
    phase: "forage",
    sourceCheckoutPath: process.cwd(),
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function runFindingsFormatSelfcheck(): void {
  const source = readFileSync(resolve(process.cwd(), "src/probe/findings-format.ts"), "utf8");
  assert(!source.includes("../loop/"), "findings-format must not import from src/loop/");
  assert(ARTIFACT_CAPS.findings.maxLines === 120, "FINDINGS cap must be 120 lines");
  assert(ARTIFACT_CAPS.findings.maxBytes > 0, "FINDINGS cap must include maxBytes");

  assert(validateAngleReportBody("", "codebase") === "empty angle report", "empty report rejected");
  assert(
    validateAngleReportBody("# x\nverdict: ok\nconfidence: high\n", "codebase") === null,
    "valid codebase report accepted",
  );
  assert(
    validateAngleReportBody("# x\nverdict: ok\n", "codebase") === "missing confidence",
    "missing confidence rejected",
  );
  assert(
    validateFindingsBody("# FINDINGS: id\nconfidence: high\n## verdict\nx\n## evidence\n- y\n") === null,
    "valid findings accepted",
  );
  assert(
    validateFindingsBody("# FINDINGS: id\nconfidence: high\n") === "missing verdict section",
    "incomplete findings rejected",
  );

  const fencedBody = ["before", "```", "secret code", "```", "after"].join("\n");
  const fenced = enforceArtifactCaps(fencedBody, ARTIFACT_CAPS.angleReport);
  assert(fenced.strippedFencedBlocks === 1, "should report one stripped fenced block");
  assert(!fenced.body.includes("secret code"), "fenced block content must be removed");
  assert(fenced.body.includes("before"), "content before fence kept");
  assert(fenced.body.includes("after"), "content after fence kept");

  const longBody = Array.from({ length: 300 }, (_, index) => `line ${index + 1}`).join("\n");
  const truncated = enforceArtifactCaps(longBody, ARTIFACT_CAPS.findings);
  const truncatedLines = truncated.body.split("\n");
  assert(truncatedLines.length === 120, "truncated findings must be 120 lines total");
  assert(
    truncatedLines[truncatedLines.length - 1] === "[truncated: 181 lines dropped]",
    "truncation marker must be last line with correct count",
  );
  assert(truncated.truncatedLines === 181, "truncatedLines metadata");
  assert(truncated.truncatedBytes === 0, "line-only truncation should not set truncatedBytes");
  for (const line of truncatedLines.slice(0, -1)) {
    assert(/^line \d+$/.test(line), "truncation must not split lines");
  }

  const noSplit = enforceArtifactCaps("single line text", ARTIFACT_CAPS.findings);
  assert(noSplit.body === "single line text", "short body unchanged");

  const outcomes: BurnerOutcome[] = [
    {
      angleId: "rank-id-fix",
      proposedVerdict: "CONFIRMED",
      reviewedVerdict: "REJECTED",
      iterations: 3,
      baselineExitCode: 1,
      experimentExitCode: 0,
      regressionResults: { "npm test": 0 },
      discarded: true,
    },
  ];
  const verdictBlock = formatBurnerVerdictsBlock(outcomes);
  assert(verdictBlock.includes("rank-id-fix: REJECTED"), "reviewed verdict wins");
  assert(formatBurnerVerdictsBlock([]) === "(none)", "empty outcomes");

  assert(formatBlockedAnglesBlock(["a", "b"]) === "a, b", "blocked ids comma-separated");
  assert(formatBlockedAnglesBlock([]) === "(none)", "empty blocked");

  const tmp = mkdtempSync(join(tmpdir(), "findings-format-selfcheck-"));
  try {
    const config = makeConfig(tmp);
    const probe = makeProbe();
    const fencedReport = ["report", "```", "secret code", "```", "end"].join("\n");
    const writeResult = writeAngleReport(config, probe, ANGLE_ID, fencedReport);
    assert(writeResult.strippedFencedBlocks === 1, "writeAngleReport reports strip");
    assert(existsSync(writeResult.path), "angle report written");
    const written = readFileSync(writeResult.path, "utf8");
    assert(!written.includes("secret code"), "fenced block not in output");
    assert(!written.includes("```"), "fence markers not in output");

    const redactionResult = writeAngleReport(config, probe, "web-context", `leaked ${FAKE_KEY}`);
    const redacted = readFileSync(redactionResult.path, "utf8");
    assert(!redacted.includes(FAKE_KEY), "writeAngleReport redacts secrets");
    assert(redacted.includes(REDACTED_SECRET), "redacted placeholder present");

    const findingsResult = writeFindings(config, probe, `# FINDINGS\n${FAKE_KEY}`);
    const findingsWritten = readFileSync(findingsResult.path, "utf8");
    assert(!findingsWritten.includes(FAKE_KEY), "writeFindings redacts secrets");
    assert(findingsResult.path.endsWith("FINDINGS.md"), "findings path");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

runFindingsFormatSelfcheck();
