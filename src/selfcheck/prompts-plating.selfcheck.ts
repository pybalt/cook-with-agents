import {
  buildPlatingPipelineVars,
  buildPlatingReviewVars,
  chefPlanPrompt,
  chefReviewPrompt,
  chefMergeAuditChildPrompt,
  chefMergeAuditParentPrompt,
  cookFixPrompt,
  cookImplementPrompt,
  fill,
  formatTestCommandsList,
} from "../prompts/prompts.js";
import type { GrillConfig, TestResult } from "../types/types.js";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`prompts-plating selfcheck failed: ${message}`);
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

function runPromptsPlatingSelfcheck(): void {
  assert(
    chefReviewPrompt.includes("all plating courses pass"),
    "chef-review must require all plating courses to pass",
  );
  assert(
    chefReviewPrompt.includes("{{platingCourseCount}}"),
    "chef-review must include plating course count",
  );
  assert(
    chefReviewPrompt.includes("{{testCommandsList}}"),
    "chef-review must list all plating courses",
  );
  assert(
    chefReviewPrompt.includes("{{platingFailure}}"),
    "chef-review must include plating failure line",
  );
  assert(
    chefReviewPrompt.includes("=== [i/n]"),
    "chef-review must explain plating output headers",
  );
  assert(
    !chefReviewPrompt.includes("{{failedCourseIndex}}"),
    "chef-review must not leave empty failed-course placeholders when plating passes",
  );
  assert(
    !chefReviewPrompt.includes("{{testCommand}}"),
    "chef-review must not rely on lone testCommand placeholder",
  );
  assert(
    chefMergeAuditChildPrompt.includes("MERGE: PASS"),
    "child merge-audit prompt must define MERGE verdict tokens",
  );
  assert(
    chefMergeAuditChildPrompt.includes("{{acceptCommand}}"),
    "child merge-audit prompt must include accept command placeholder",
  );
  assert(
    chefMergeAuditParentPrompt.includes("{{acceptCommand}}"),
    "parent merge-audit prompt must include accept command placeholder",
  );
  assert(
    chefReviewPrompt.includes("{{acceptCommandPass}}") &&
      chefReviewPrompt.includes("{{acceptCommandDone}}"),
    "chef-review prompt must include accept command placeholders",
  );
  assert(
    chefMergeAuditChildPrompt.includes("Review only"),
    "child merge-audit prompt must be review-only",
  );
  assert(
    chefMergeAuditChildPrompt.includes("{{childWorktreePath}}") &&
      chefMergeAuditChildPrompt.includes("{{childBranch}}") &&
      chefMergeAuditChildPrompt.includes("{{parentBranch}}"),
    "child merge-audit prompt must receive child worktree path and branch names",
  );
  assert(
    chefMergeAuditChildPrompt.includes("committed tip"),
    "child merge-audit prompt must explain that only the committed branch tip merges",
  );
  assert(
    chefMergeAuditParentPrompt.includes("MERGE: ROLLBACK_RANK"),
    "parent merge-audit prompt must define rollback verdict",
  );
  assert(
    chefMergeAuditParentPrompt.includes("{{stepIds}}") &&
      chefMergeAuditParentPrompt.includes("Combined coherence"),
    "parent merge-audit prompt must include wave step ids and combined coherence",
  );
  assert(
    chefMergeAuditParentPrompt.includes("{{parentWorktreePath}}") &&
      chefMergeAuditParentPrompt.includes("{{parentBranch}}"),
    "parent merge-audit prompt must receive parent worktree path and branch",
  );
  assert(
    !chefReviewPrompt.includes("{{testExitCode}}"),
    "chef-review must not duplicate exit code via testExitCode when platingFailure covers it",
  );

  assert(
    chefPlanPrompt.includes("{{testCommandsList}}"),
    "chef-plan must receive the real plating command list",
  );
  assert(
    chefPlanPrompt.includes("{{platingCourseCount}}"),
    "chef-plan must receive plating course count",
  );
  assert(
    chefPlanPrompt.includes("verifiable by the plating pipeline"),
    "chef-plan must cite plating pipeline in acceptance criteria example",
  );
  assert(
    chefPlanPrompt.includes("do not invent commands"),
    "chef-plan must forbid inventing plating commands",
  );
  assert(
    chefPlanPrompt.includes("short real description"),
    "chef-plan must require funny name plus real description",
  );
  assert(
    chefPlanPrompt.includes("(id: <stable-kebab-id>)") &&
      chefPlanPrompt.includes("depends_on:"),
    "chef-plan must require stable step ids and explicit depends_on",
  );
  assert(
    chefPlanPrompt.includes("Maximize width") || chefPlanPrompt.includes("maximize parallelism"),
    "chef-plan must instruct maximizing parallel steps",
  );
  assert(
    chefPlanPrompt.includes("must not write the same files"),
    "chef-plan must require file-scope isolation between parallel steps",
  );

  assert(
    cookImplementPrompt.includes("child worktree"),
    "cook-implement must state the child worktree context",
  );
  assert(
    cookImplementPrompt.includes("git add -A"),
    "cook-implement must instruct committing before finishing",
  );
  assert(
    cookImplementPrompt.includes("{{assignedStepScope}}"),
    "cook-implement must receive the step-scoped Current Step slice",
  );
  assert(
    cookImplementPrompt.includes("ignore every entry that is not yours"),
    "cook-implement must tell the cook to ignore sibling entries in Current Step",
  );
  assert(
    cookFixPrompt.includes("parent worktree"),
    "cook-fix must state the parent worktree context for review fixes",
  );
  assert(
    cookFixPrompt.includes("{{parentWorktreePath}}"),
    "cook-fix must include parent worktree path placeholder",
  );
  assert(
    cookFixPrompt.includes("git add -A"),
    "cook-fix must instruct committing before finishing",
  );

  assert(
    cookImplementPrompt.includes("{{testCommandsList}}"),
    "cook-implement must receive the full plating list",
  );
  assert(
    !cookImplementPrompt.includes("{{testCommand}}"),
    "cook-implement must not rely on lone testCommand placeholder",
  );

  assert(
    cookFixPrompt.includes("{{platingFailure}}"),
    "cook-fix must include plating failure line",
  );
  assert(
    cookFixPrompt.includes("{{testCommandsList}}"),
    "cook-fix must receive the full plating list",
  );
  assert(
    cookFixPrompt.includes("=== [i/n]"),
    "cook-fix must explain plating output headers",
  );

  for (const [name, prompt] of [
    ["chef-plan", chefPlanPrompt],
    ["chef-review", chefReviewPrompt],
    ["cook-implement", cookImplementPrompt],
    ["cook-fix", cookFixPrompt],
  ] as const) {
    assert(
      prompt.includes("SOLID") && prompt.includes("GRASP") && prompt.includes("DRY"),
      `${name} must enforce the SOLID/GRASP/DRY design standard`,
    );
    assert(
      prompt.includes("self-explanatory"),
      `${name} must require self-explanatory code without comments`,
    );
    assert(
      prompt.includes("production-grade") && prompt.includes("optimistic design"),
      `${name} must require production-grade, non-optimistic design`,
    );
    assert(
      prompt.includes("distributed-systems"),
      `${name} must require distributed-systems awareness`,
    );
  }

  const commands = ["npm run typecheck", "npm test", "npm run lint"];
  assert(
    formatTestCommandsList(commands) ===
      "1. npm run typecheck\n2. npm test\n3. npm run lint",
    "test command list should be numbered",
  );

  const pipelineVars = buildPlatingPipelineVars(makeConfig(commands));
  assert(pipelineVars.platingCourseCount === "3", "pipeline vars course count");
  assert(
    pipelineVars.testCommandsList.includes("2. npm test"),
    "pipeline vars should list all courses",
  );

  const combined = [
    "=== [1/3] npm run typecheck (exit 0) ===",
    "typecheck ok",
    "=== [2/3] npm test (exit 1) ===",
    "tests failed",
    "(stopped — remaining commands not run)",
  ].join("\n");

  const testResult: TestResult = {
    exitCode: 1,
    stdout: "",
    stderr: "",
    combined,
  };

  const platingVars = buildPlatingReviewVars(makeConfig(commands), testResult);
  assert(
    platingVars.platingFailure === "Plating failed on course 2/3: npm test",
    "plating failure line should name course index and command",
  );
  assert(platingVars.failedCourseIndex === "2", "failed course index should be 2");
  assert(platingVars.failedCourseTotal === "3", "failed course total should be 3");
  assert(platingVars.failedCourseCommand === "npm test", "failed course command should be npm test");

  const filledReview = fill(chefReviewPrompt, {
    specPath: ".kitchen/dishes/test/SPEC.md",
    planPath: ".kitchen/dishes/test/PLAN.md",
    ...platingVars,
    testOutput: combined,
  });

  assert(
    filledReview.includes("Plating failed on course 2/3: npm test"),
    "filled review prompt should include plating failure line",
  );
  assert(
    filledReview.includes("1. npm run typecheck"),
    "filled review prompt should list all plating courses",
  );

  const passResult: TestResult = {
    exitCode: 0,
    stdout: "",
    stderr: "",
    combined: "=== [1/3] npm run typecheck (exit 0) ===\nok",
  };
  const passVars = buildPlatingReviewVars(makeConfig(commands), passResult);
  assert(passVars.platingFailure === "", "pass path should leave platingFailure empty");
  const passFilled = fill(chefReviewPrompt, {
    specPath: ".kitchen/dishes/test/SPEC.md",
    planPath: ".kitchen/dishes/test/PLAN.md",
    ...passVars,
    testOutput: passResult.combined,
  });
  assert(
    !passFilled.includes("name failing course"),
    "pass path must not instruct naming a failing course with empty placeholders",
  );

  const filledPlan = fill(chefPlanPrompt, {
    specPath: ".kitchen/dishes/test/SPEC.md",
    planPath: ".kitchen/dishes/test/PLAN.md",
    reviewPath: ".kitchen/dishes/test/REVIEW.md",
    ...pipelineVars,
  });
  assert(
    filledPlan.includes("1. npm run typecheck"),
    "filled plan prompt should list real plating courses",
  );

  const filledImplement = fill(cookImplementPrompt, {
    specPath: ".kitchen/dishes/test/SPEC.md",
    planPath: ".kitchen/dishes/test/PLAN.md",
    reviewPath: ".kitchen/dishes/test/REVIEW.md",
    assignedStepLine: "Step 1: example (id: example)",
    assignedStepScope: "Step 1: example (id: example)\nFiles: src/example.ts",
    ...pipelineVars,
  });
  assert(
    filledImplement.includes("2. npm test"),
    "filled implement prompt should list full plating pipeline",
  );
  assert(
    filledImplement.includes("Step 1: example (id: example)"),
    "filled implement prompt should include assigned step line",
  );

  const filledFix = fill(cookFixPrompt, {
    planPath: ".kitchen/dishes/test/PLAN.md",
    reviewPath: ".kitchen/dishes/test/REVIEW.md",
    ...platingVars,
    testOutput: combined,
  });
  assert(
    filledFix.includes("Plating failed on course 2/3: npm test"),
    "filled fix prompt should include plating failure line",
  );

  const mixedConfig: GrillConfig = {
    ...makeConfig(["npm run typecheck"]),
    platingCourses: [
      { kind: "command", command: "npm run typecheck" },
      { kind: "taster", brief: "verify the feature works end-to-end" },
    ],
  };
  const mixedVars = buildPlatingPipelineVars(mixedConfig);
  assert(mixedVars.platingCourseCount === "2", "mixed config should count taster courses");
  assert(
    mixedVars.testCommandsList.includes("taster: verify the feature works end-to-end"),
    "mixed config should list taster course label",
  );
  assert(
    mixedVars.testCommandsList.includes("1. npm run typecheck"),
    "mixed config should list command courses",
  );
}

runPromptsPlatingSelfcheck();
