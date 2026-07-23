import {
  formatResumeFailureMessage,
  resolveResumeAction,
} from "../loop/resume-action.js";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`resume-action selfcheck failed: ${message}`);
  }
}

function runResumeActionSelfcheck(): void {
  const failureMessage = "Session failed and cannot be resumed without --force.\nReason: test";

  const plan = resolveResumeAction({
    phase: "plan",
    force: false,
    failureMessage,
  });
  assert(plan.type === "run" && plan.entry === "new-slice", "plan should run new-slice");

  const implement = resolveResumeAction({
    phase: "implement",
    force: false,
    failureMessage,
  });
  assert(
    implement.type === "run" && implement.entry === "new-slice",
    "implement should run new-slice",
  );

  for (const phase of ["test", "review"] as const) {
    const action = resolveResumeAction({ phase, force: false, failureMessage });
    assert(
      action.type === "run" && action.entry === "test-cycle",
      `${phase} should run test-cycle`,
    );
  }

  const fixWithoutChild = resolveResumeAction({ phase: "fix", force: false, failureMessage });
  assert(
    fixWithoutChild.type === "run" && fixWithoutChild.entry === "test-cycle",
    "fix without active child should run test-cycle",
  );

  const fixOnChild = resolveResumeAction({
    phase: "fix",
    force: false,
    failureMessage,
    currentRankId: "alpha",
    childWorktreePaths: { alpha: "/tmp/step-alpha" },
  });
  assert(
    fixOnChild.type === "run" && fixOnChild.entry === "fix-on-child",
    "fix with active child should run fix-on-child",
  );

  const done = resolveResumeAction({ phase: "done", force: false, failureMessage });
  assert(done.type === "exit" && done.exitCode === 0, "done should exit 0");

  const failed = resolveResumeAction({ phase: "failed", force: false, failureMessage });
  assert(
    failed.type === "exit" && failed.exitCode === 1 && failed.message === failureMessage,
    "failed without force should exit 1 with message",
  );

  const forced = resolveResumeAction({ phase: "failed", force: true, failureMessage });
  assert(
    forced.type === "run" && forced.entry === "new-slice",
    "failed with --force should restart new-slice",
  );

  const recovery = resolveResumeAction({ phase: "recovery", force: false, failureMessage });
  assert(
    recovery.type === "run" && recovery.entry === "new-slice",
    "recovery should resume into replan without --force",
  );

  const midRank = resolveResumeAction({
    phase: "rank",
    force: false,
    failureMessage,
    currentRankStepIds: ["alpha", "beta"],
    childWorktreePaths: { alpha: "/tmp/step-alpha" },
  });
  assert(
    midRank.type === "run" && midRank.entry === "continue-rank",
    "rank phase with active wave should continue-rank",
  );

  const blocked = formatResumeFailureMessage(
    "## Executor BLOCKED (implement)\n\nBLOCKED: missing API key",
    { lastVerdict: undefined, fixAttempts: 0, sliceIndex: 2 },
    5,
  );
  assert(blocked.includes("BLOCKED: missing API key"), "failure message should include BLOCKED line");

  const exhausted = formatResumeFailureMessage(
    "## Fix attempts exhausted\n\nReached max fix attempts (5)",
    { lastVerdict: "FAIL", fixAttempts: 5, sliceIndex: 1 },
    5,
  );
  assert(exhausted.includes("max fix attempts"), "failure message should mention max fixes");
}

runResumeActionSelfcheck();
