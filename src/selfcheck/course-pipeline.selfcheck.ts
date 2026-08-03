import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { buildCommandCourses } from "../plating/course-registry.js";
import {
  parseFailedCourseFromCombined,
  runCoursePipeline,
} from "../plating/course-pipeline.js";
import {
  computePlatingFingerprint,
  createPlatingCheckpoint,
  readParentHeadSha,
  readWorktreeDirtyHash,
  recordPlatingCourseCompleted,
  validatePlatingCheckpointForResume,
} from "../plating/plating-checkpoint.js";
import {
  type Course,
  type CourseContext,
  type CourseResult,
} from "../plating/course.js";
import type { GrillConfig } from "../types/types.js";

const platingDir = join(dirname(fileURLToPath(import.meta.url)), "..", "plating");

const FORBIDDEN_IMPORTS = [
  "../loop/",
  "../providers/",
  "@cursor/sdk",
  "../dag/",
  "../kitchen/worktrees/",
];

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`course-pipeline selfcheck failed: ${message}`);
  }
}

class StubPassCourse implements Course {
  readonly kind = "stub-pass";
  readonly label = "stub-pass";

  execute(_ctx: CourseContext): Promise<CourseResult> {
    return Promise.resolve({
      pass: true,
      exitCode: 0,
      evidence: "stub ok",
      stdout: "stub ok",
      stderr: "",
    });
  }
}

class StubFailCourse implements Course {
  readonly kind = "stub-fail";
  readonly label = "stub-fail";

  execute(_ctx: CourseContext): Promise<CourseResult> {
    return Promise.resolve({
      pass: false,
      exitCode: 2,
      evidence: "stub failed",
      stdout: "",
      stderr: "stub failed",
    });
  }
}

function assertPlatingImportBoundary(): void {
  const modules = [
    "course.ts",
    "command-course.ts",
    "course-registry.ts",
    "course-pipeline.ts",
    "plating-checkpoint.ts",
    "taster-course.ts",
    "taster-verdict.ts",
  ];

  for (const moduleName of modules) {
    const source = readFileSync(join(platingDir, moduleName), "utf8");
    for (const forbidden of FORBIDDEN_IMPORTS) {
      assert(
        !source.includes(forbidden),
        `${moduleName} must not import ${forbidden}`,
      );
    }
  }
}

function makeConfig(testCommands: string[]): GrillConfig {
  return {
    chef: { id: "test" },
    cook: { id: "test" },
    cwd: process.cwd(),
    kitchenDir: ".kitchen",
    testCommand: testCommands[0] ?? "npm test",
    testCommands,
    platingCourses: testCommands.map((command) => ({ kind: "command", command })),
    maxIterations: 1,
    maxFixAttemptsPerSlice: 1,
    maxParallelSteps: 4,
    maxTransportRetries: 3,
    persistExecutorSession: true,
    sessionTtlDays: 15,
    maxSessions: 10,
    apiKey: "test",
  };
}

async function runCoursePipelineSelfcheck(): Promise<void> {
  assertPlatingImportBoundary();

  const testCommands = ["npm run typecheck", "npm test", "npm run lint"];
  const config = makeConfig(testCommands);
  const registryCourses = buildCommandCourses(config.testCommands);

  assert(registryCourses.length === 3, "registry should map each test command to a course");
  assert(
    registryCourses.every((course) => course.kind === "command"),
    "registry courses should be command courses",
  );
  assert(
    registryCourses.every((course, index) => course.label === testCommands[index]),
    "registry course labels should match test commands",
  );

  const emptyResult = await runCoursePipeline([], { cwd: process.cwd() });
  assert(emptyResult.exitCode === 0, "empty course list should exit 0");
  assert(emptyResult.combined === "", "empty course list should have empty combined output");

  const allPass = await runCoursePipeline(
    [
      new StubPassCourse(),
      new StubPassCourse(),
      new StubPassCourse(),
    ],
    { cwd: process.cwd() },
  );
  assert(allPass.exitCode === 0, "all-pass pipeline should exit 0");
  assert(
    !allPass.combined.includes("(stopped — remaining commands not run)"),
    "all-pass pipeline should not include stopped line",
  );

  const executions: string[] = [];
  const failFastCourses: Course[] = [
    {
      kind: "tracked",
      label: "npm run typecheck",
      execute() {
        executions.push("npm run typecheck");
        return Promise.resolve({
          pass: true,
          exitCode: 0,
          evidence: "typecheck ok",
          stdout: "typecheck ok",
          stderr: "",
        });
      },
    },
    {
      kind: "tracked",
      label: "npm test",
      execute() {
        executions.push("npm test");
        return Promise.resolve({
          pass: false,
          exitCode: 1,
          evidence: "tests failed",
          stdout: "",
          stderr: "tests failed",
        });
      },
    },
    {
      kind: "tracked",
      label: "npm run lint",
      execute() {
        executions.push("npm run lint");
        return Promise.resolve({
          pass: true,
          exitCode: 0,
          evidence: "lint ok",
          stdout: "lint ok",
          stderr: "",
        });
      },
    },
  ];

  const failFast = await runCoursePipeline(failFastCourses, { cwd: process.cwd() });
  assert(failFast.exitCode === 1, "fail-fast pipeline should return first failure exit code");
  assert(executions.length === 2, "fail-fast pipeline should stop after course 2");
  assert(executions[2] === undefined, "course 3 must not run after fail-fast");
  assert(failFast.combined.includes("[2/3]"), "combined should include failing course header");
  assert(
    failFast.combined.includes("(stopped — remaining commands not run)"),
    "combined should note remaining commands were skipped",
  );
  assert(!failFast.combined.includes("[3/3]"), "combined must not include course 3 header");

  const failed = parseFailedCourseFromCombined(failFast.combined);
  assert(failed?.index === 2, "failed course index should be 2");
  assert(failed?.total === 3, "failed course total should be 3");
  assert(failed?.command === "npm test", "failed course command should be npm test");

  const stubPipeline = await runCoursePipeline(
    [new StubPassCourse(), new StubFailCourse()],
    { cwd: process.cwd() },
  );
  assert(stubPipeline.exitCode === 2, "stub fail course should propagate exit code");
  assert(
    stubPipeline.combined.includes("stub-pass"),
    "stub courses should appear in combined headers without editing pipeline module",
  );

  const passFalseExitZeroExecutions: string[] = [];
  const passFalseExitZeroCourses: Course[] = [
    {
      kind: "tracked",
      label: "course-one",
      execute() {
        passFalseExitZeroExecutions.push("course-one");
        return Promise.resolve({
          pass: true,
          exitCode: 0,
          evidence: "ok",
          stdout: "ok",
          stderr: "",
        });
      },
    },
    {
      kind: "tracked",
      label: "course-two",
      execute() {
        passFalseExitZeroExecutions.push("course-two");
        return Promise.resolve({
          pass: false,
          exitCode: 0,
          evidence: "logical failure",
          stdout: "",
          stderr: "logical failure",
        });
      },
    },
    {
      kind: "tracked",
      label: "course-three",
      execute() {
        passFalseExitZeroExecutions.push("course-three");
        return Promise.resolve({
          pass: true,
          exitCode: 0,
          evidence: "never run",
          stdout: "never run",
          stderr: "",
        });
      },
    },
  ];

  const passFalseExitZero = await runCoursePipeline(passFalseExitZeroCourses, { cwd: process.cwd() });
  assert(passFalseExitZero.exitCode === 1, "pass false with exit 0 should fail pipeline with exit 1");
  assert(passFalseExitZeroExecutions.length === 2, "pipeline should stop after pass false with exit 0");
  assert(passFalseExitZeroExecutions[2] === undefined, "course 3 must not run after pass false");
  assert(
    passFalseExitZero.combined.includes("(stopped — remaining commands not run)"),
    "pass false with exit 0 should include stopped line",
  );

  const resumeExecutions: string[] = [];
  const resumeCourses: Course[] = [
    {
      kind: "tracked",
      label: "npm run typecheck",
      execute() {
        resumeExecutions.push("npm run typecheck");
        return Promise.resolve({
          pass: true,
          exitCode: 0,
          evidence: "typecheck ok",
          stdout: "typecheck ok",
          stderr: "",
        });
      },
    },
    {
      kind: "tracked",
      label: "npm test",
      execute() {
        resumeExecutions.push("npm test");
        return Promise.resolve({
          pass: true,
          exitCode: 0,
          evidence: "tests ok",
          stdout: "tests ok",
          stderr: "",
        });
      },
    },
    {
      kind: "tracked",
      label: "npm run lint",
      execute() {
        resumeExecutions.push("npm run lint");
        return Promise.resolve({
          pass: true,
          exitCode: 0,
          evidence: "lint ok",
          stdout: "lint ok",
          stderr: "",
        });
      },
    },
  ];

  const fingerprint = computePlatingFingerprint({
    courseIds: ["npm run typecheck", "npm test", "npm run lint"],
    parentHeadSha: "deadbeef",
    sliceIndex: 0,
  });
  let checkpoint = createPlatingCheckpoint(fingerprint);
  checkpoint = recordPlatingCourseCompleted(checkpoint, 0, "npm run typecheck", 0, "typecheck ok");
  checkpoint = recordPlatingCourseCompleted(checkpoint, 1, "npm test", 0, "tests ok");
  const startIndex = validatePlatingCheckpointForResume(checkpoint, fingerprint);
  assert(startIndex === 2, "valid checkpoint should resume from nextIndex");

  const resumed = await runCoursePipeline(resumeCourses, { cwd: process.cwd() }, {
    startIndex,
    completedSnapshot: checkpoint.completed,
  });
  assert(resumed.exitCode === 0, "resumed pipeline should pass");
  assert(resumeExecutions.length === 1, "resumed pipeline should only run remaining course");
  assert(resumeExecutions[0] === "npm run lint", "resumed pipeline should run course 3 only");
  assert(resumed.combined.includes("typecheck ok"), "resumed combined should include prior completions");
  assert(resumed.combined.includes("tests ok"), "resumed combined should include prior completions");
  assert(resumed.combined.includes("lint ok"), "resumed combined should include new completion");

  const driftFingerprint = computePlatingFingerprint({
    courseIds: ["npm run typecheck", "npm test", "npm run lint"],
    parentHeadSha: "newhead",
    sliceIndex: 0,
  });
  assert(
    validatePlatingCheckpointForResume(checkpoint, driftFingerprint) === 0,
    "fingerprint drift should invalidate resume start index",
  );

  const gitRepo = mkdtempSync(join(tmpdir(), "grill-plating-dirty-"));
  try {
    spawnSync("git", ["init"], { cwd: gitRepo, encoding: "utf8" });
    spawnSync("git", ["config", "user.email", "plating@test"], { cwd: gitRepo, encoding: "utf8" });
    spawnSync("git", ["config", "user.name", "plating selfcheck"], { cwd: gitRepo, encoding: "utf8" });
    writeFileSync(join(gitRepo, "base.txt"), "base\n");
    spawnSync("git", ["add", "base.txt"], { cwd: gitRepo, encoding: "utf8" });
    spawnSync("git", ["commit", "-m", "init"], { cwd: gitRepo, encoding: "utf8" });
    const cleanHead = readParentHeadSha(gitRepo);
    const cleanFingerprint = computePlatingFingerprint({
      courseIds: ["npm test"],
      parentHeadSha: cleanHead,
      parentPath: gitRepo,
      sliceIndex: 0,
    });
    writeFileSync(join(gitRepo, "dirty.txt"), "dirty\n");
    const dirtyFingerprint = computePlatingFingerprint({
      courseIds: ["npm test"],
      parentHeadSha: cleanHead,
      parentPath: gitRepo,
      sliceIndex: 0,
    });
    assert(
      cleanFingerprint !== dirtyFingerprint,
      "uncommitted worktree changes must change plating fingerprint",
    );
    const explicitDirty = readWorktreeDirtyHash(gitRepo);
    const explicitFingerprint = computePlatingFingerprint({
      courseIds: ["npm test"],
      parentHeadSha: cleanHead,
      worktreeDirtyHash: explicitDirty,
      sliceIndex: 0,
    });
    assert(
      explicitFingerprint === dirtyFingerprint,
      "worktreeDirtyHash input should match parentPath-derived dirty fingerprint",
    );
  } finally {
    rmSync(gitRepo, { recursive: true, force: true });
  }
}

async function runFailedCourseResumeSelfcheck(): Promise<void> {
  const fingerprint = computePlatingFingerprint({
    courseIds: ["course-alpha", "course-beta"],
    parentHeadSha: "deadbeef",
    sliceIndex: 0,
  });

  const firstRunExecutions: number[] = [];
  const recordedEntries: { index: number; courseId: string; exitCode: number }[] = [];
  let checkpoint = createPlatingCheckpoint(fingerprint);

  const failingFirstRun: Course[] = [
    {
      kind: "tracked",
      label: "course-alpha",
      execute() {
        firstRunExecutions.push(0);
        return Promise.resolve({
          pass: false,
          exitCode: 1,
          evidence: "alpha failed",
          stdout: "",
          stderr: "alpha failed",
        });
      },
    },
    {
      kind: "tracked",
      label: "course-beta",
      execute() {
        firstRunExecutions.push(1);
        return Promise.resolve({
          pass: true,
          exitCode: 0,
          evidence: "beta ok",
          stdout: "beta ok",
          stderr: "",
        });
      },
    },
  ];

  const firstRun = await runCoursePipeline(failingFirstRun, { cwd: process.cwd() }, {
    onCourseCompleted(entry) {
      recordedEntries.push({ index: entry.index, courseId: entry.courseId, exitCode: entry.exitCode });
      checkpoint = recordPlatingCourseCompleted(
        checkpoint,
        entry.index,
        entry.courseId,
        entry.exitCode,
        entry.output,
      );
    },
  });
  assert(firstRun.exitCode === 1, "first run should fail on course 1");
  assert(firstRunExecutions.length === 1, "first run should stop at failing course 1");
  assert(
    !recordedEntries.some((entry) => entry.index === 0),
    "failing course must not fire onCourseCompleted",
  );
  assert(
    !checkpoint.completed.some((entry) => entry.index === 0),
    "checkpoint must have no completed entry for failed course index 0",
  );

  const resumeStartIndex = validatePlatingCheckpointForResume(checkpoint, fingerprint);
  assert(resumeStartIndex === 0, "resume with unchanged fingerprint should restart failed course");

  const secondRunExecutions: number[] = [];
  const passingSecondRun: Course[] = [
    {
      kind: "tracked",
      label: "course-alpha",
      execute() {
        secondRunExecutions.push(0);
        return Promise.resolve({
          pass: true,
          exitCode: 0,
          evidence: "alpha ok",
          stdout: "alpha ok",
          stderr: "",
        });
      },
    },
    {
      kind: "tracked",
      label: "course-beta",
      execute() {
        secondRunExecutions.push(1);
        return Promise.resolve({
          pass: true,
          exitCode: 0,
          evidence: "beta ok",
          stdout: "beta ok",
          stderr: "",
        });
      },
    },
  ];

  const secondRun = await runCoursePipeline(passingSecondRun, { cwd: process.cwd() }, {
    startIndex: resumeStartIndex,
    completedSnapshot: checkpoint.completed,
  });
  assert(secondRun.exitCode === 0, "resumed run should pass once course 1 succeeds");
  assert(secondRunExecutions.includes(0), "resume must re-execute course index 0");
  assert(secondRunExecutions.includes(1), "resume must execute remaining course index 1");

  let legacyCheckpoint = createPlatingCheckpoint(fingerprint);
  legacyCheckpoint = recordPlatingCourseCompleted(legacyCheckpoint, 0, "course-alpha", 0, "alpha ok");
  legacyCheckpoint = recordPlatingCourseCompleted(legacyCheckpoint, 1, "course-beta", 1, "beta failed");
  legacyCheckpoint = { ...legacyCheckpoint, nextIndex: 2 };
  assert(
    validatePlatingCheckpointForResume(legacyCheckpoint, fingerprint) === 1,
    "legacy checkpoint with recorded failed entry should clamp resume to first failed index",
  );

  const missingGitDir = mkdtempSync(join(tmpdir(), "grill-plating-no-git-"));
  try {
    let headShaThrew = false;
    try {
      readParentHeadSha(missingGitDir);
    } catch {
      headShaThrew = true;
    }
    assert(headShaThrew, "readParentHeadSha should throw when git rev-parse fails");
  } finally {
    rmSync(missingGitDir, { recursive: true, force: true });
  }
}

await runCoursePipelineSelfcheck();
await runFailedCourseResumeSelfcheck();
