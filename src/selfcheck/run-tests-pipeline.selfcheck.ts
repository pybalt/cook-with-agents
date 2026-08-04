import {
  aggregatePipelineTestResult,
  buildPipelineCombined,
  formatPlatingFailureLog,
  formatPlatingStartLog,
  parseFailedCourseFromCombined,
  truncatePipelineCombined,
} from "../plating/run-tests-pipeline.js";
import {
  computePlatingFingerprint,
  createPlatingCheckpoint,
  recordPlatingCourseCompleted,
  validatePlatingCheckpointForResume,
} from "../plating/plating-checkpoint.js";
import type { TestResult } from "../types/types.js";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`run-tests-pipeline selfcheck failed: ${message}`);
  }
}

async function runTestsPipelineSelfcheck(): Promise<void> {
  const commands = ["npm run typecheck", "npm test", "npm run lint"];
  const runs: string[] = [];

  const result = await aggregatePipelineTestResult(commands, (command) => {
    runs.push(command);
    if (command === "npm run typecheck") {
      return { exitCode: 0, stdout: "typecheck ok", stderr: "", combined: "typecheck ok" };
    }
    if (command === "npm test") {
      return { exitCode: 1, stdout: "", stderr: "tests failed", combined: "tests failed" };
    }
    return { exitCode: 0, stdout: "lint ok", stderr: "", combined: "lint ok" };
  });

  assert(result.exitCode === 1, "pipeline should return first failure exit code");
  assert(runs.length === 2, "pipeline should stop after course 2");
  assert(runs[2] === undefined, "course 3 must not run after fail-fast");
  assert(result.combined.includes("[2/3]"), "combined should include failing course header");
  assert(
    result.combined.includes("(stopped — remaining commands not run)"),
    "combined should note remaining commands were skipped",
  );
  assert(!result.combined.includes("[3/3]"), "combined must not include course 3 header");

  const failed = parseFailedCourseFromCombined(result.combined);
  assert(failed?.index === 2, "failed course index should be 2");
  assert(failed?.total === 3, "failed course total should be 3");
  assert(failed?.command === "npm test", "failed course command should be npm test");
  assert(
    formatPlatingFailureLog(failed!.index, failed!.total, failed!.command) ===
      "plating failed on course 2/3: npm test",
    "failure log should use course index and command",
  );

  const allPass = await aggregatePipelineTestResult(commands, () => ({
    exitCode: 0,
    stdout: "ok",
    stderr: "",
    combined: "ok",
  }));
  assert(allPass.exitCode === 0, "all-pass pipeline should exit 0");
  assert(
    !allPass.combined.includes("(stopped — remaining commands not run)"),
    "all-pass pipeline should not include stopped line",
  );

  assert(
    formatPlatingStartLog(commands) ===
      "plating for service — 3 courses: typecheck, test, lint",
    "start log should summarize course names",
  );

  const sections = buildPipelineCombined(
    [
      { command: "npm run typecheck", result: { exitCode: 0, stdout: "", stderr: "", combined: "a" } },
      { command: "npm test", result: { exitCode: 1, stdout: "", stderr: "", combined: "b" } },
    ],
    { stoppedEarly: true, totalCommands: 3 },
  );
  assert(sections.includes("=== [1/3] npm run typecheck (exit 0) ==="), "section 1 header");
  assert(sections.includes("=== [2/3] npm test (exit 1) ==="), "section 2 header");

  const longBody = "x".repeat(60_000);
  const longCombined = buildPipelineCombined(
    [
      {
        command: "npm run typecheck",
        result: { exitCode: 0, stdout: "", stderr: "", combined: "ok" },
      },
      {
        command: "npm test",
        result: { exitCode: 1, stdout: "", stderr: "", combined: longBody },
      },
    ],
    { stoppedEarly: true, totalCommands: 3 },
  );
  const truncated = truncatePipelineCombined(longCombined, 2);
  assert(truncated.length <= 50_000, "truncated combined should respect limit");
  assert(truncated.includes("[2/3] npm test (exit 1)"), "truncated combined should keep failure header");
  assert(truncated.includes("truncated for chef review"), "truncated combined should document truncation");

  const fingerprint = computePlatingFingerprint({
    courseIds: commands,
    parentHeadSha: "abc",
    sliceIndex: 0,
  });
  let checkpoint = createPlatingCheckpoint(fingerprint);
  checkpoint = recordPlatingCourseCompleted(checkpoint, 0, commands[0]!, 0, "typecheck ok");
  const resumeRuns: string[] = [];
  const resumed = await aggregatePipelineTestResult(
    commands,
    (command) => {
      resumeRuns.push(command);
      return { exitCode: 0, stdout: "ok", stderr: "", combined: `${command} ok` };
    },
    {
      startIndex: validatePlatingCheckpointForResume(checkpoint, fingerprint),
      completedSnapshot: checkpoint.completed,
    },
  );
  assert(resumed.exitCode === 0, "resumed aggregate pipeline should pass");
  assert(resumeRuns.length === 2, "resumed aggregate pipeline should skip completed course");
  assert(resumeRuns[0] === "npm test", "resumed aggregate pipeline should start at course 2");
  assert(resumed.combined.includes("typecheck ok"), "resumed aggregate combined should include checkpoint output");

  let transportCheckpoint = createPlatingCheckpoint(fingerprint);
  transportCheckpoint = recordPlatingCourseCompleted(
    transportCheckpoint,
    0,
    commands[0]!,
    0,
    "typecheck ok",
  );
  assert(
    validatePlatingCheckpointForResume(transportCheckpoint, fingerprint) === 1,
    "transport exhaustion should preserve completed checkpoint nextIndex",
  );
}

await runTestsPipelineSelfcheck();
