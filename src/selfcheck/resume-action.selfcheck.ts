import {
  formatResumeFailureMessage,
  loopEntryFromRecoveryIntent,
  resolveResumeAction,
} from "../loop/resume-action.js";
import type { RecoveryIntent } from "../types/types.js";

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

  const fixWithoutChild = resolveResumeAction({
    phase: "fix",
    force: false,
    failureMessage,
    parentWorktreePath: "/tmp/trees/parent",
    currentRankStepIds: ["alpha", "beta"],
  });
  assert(
    fixWithoutChild.type === "run" && fixWithoutChild.entry === "fix-on-parent",
    "fix without active child should run fix-on-parent",
  );

  const forceOnFix = resolveResumeAction({
    phase: "fix",
    force: true,
    failureMessage,
    currentRankId: "alpha",
    childWorktreePaths: { alpha: "/tmp/step-alpha" },
  });
  assert(
    forceOnFix.type === "run" && forceOnFix.entry === "new-slice",
    "force on fix should abandon fix-on-child and new-slice",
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
    "recovery without intent should legacy-fallback to replan",
  );

  const recoveryMidRank = resolveResumeAction({
    phase: "recovery",
    force: false,
    failureMessage,
    currentRankStepIds: ["alpha"],
    childWorktreePaths: { alpha: "/tmp/step-alpha" },
  });
  assert(
    recoveryMidRank.type === "run" && recoveryMidRank.entry === "continue-rank",
    "recovery legacy fallback with active rank children should continue-rank",
  );

  const recoveryFixOnParent = resolveResumeAction({
    phase: "recovery",
    force: false,
    failureMessage,
    lastVerdict: "FAIL",
    parentWorktreePath: "/tmp/trees/parent",
  });
  assert(
    recoveryFixOnParent.type === "run" && recoveryFixOnParent.entry === "fix-on-parent",
    "recovery legacy fallback with FAIL and parent should fix-on-parent",
  );

  const intentCases: Array<{ intent: RecoveryIntent; entry: string }> = [
    { intent: "continue-rank", entry: "continue-rank" },
    { intent: "retry-child-audit", entry: "continue-rank" },
    { intent: "retry-parent-audit", entry: "parent-audit-retry" },
    { intent: "fix-parent-audit", entry: "parent-audit-fix" },
    { intent: "fix-on-parent", entry: "fix-on-parent" },
    { intent: "retry-plating", entry: "test-cycle" },
    { intent: "replan", entry: "new-slice" },
  ];
  for (const { intent, entry } of intentCases) {
    assert(
      loopEntryFromRecoveryIntent(intent) === entry,
      `loopEntryFromRecoveryIntent(${intent}) should be ${entry}`,
    );
    const action = resolveResumeAction({
      phase: "recovery",
      force: false,
      failureMessage,
      recovery: {
        intent,
        cause: "transport",
        attempts: 0,
        madeProgress: false,
      },
    });
    assert(
      action.type === "run" && action.entry === entry,
      `recovery with intent ${intent} should run ${entry}`,
    );
  }

  const intentOverridesLegacy = resolveResumeAction({
    phase: "recovery",
    force: false,
    failureMessage,
    lastVerdict: "FAIL",
    parentWorktreePath: "/tmp/trees/parent",
    recovery: {
      intent: "replan",
      cause: "transport",
      attempts: 0,
      madeProgress: false,
    },
  });
  assert(
    intentOverridesLegacy.type === "run" && intentOverridesLegacy.entry === "new-slice",
    "recovery intent should override legacy fix-on-parent inference",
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

  for (const intent of ["retry-parent-audit"] as const) {
    const mergeAuditRetry = resolveResumeAction({
      phase: "merge-audit",
      force: false,
      failureMessage,
      recovery: {
        intent,
        cause: "operational",
        attempts: 1,
        madeProgress: false,
      },
    });
    assert(
      mergeAuditRetry.type === "run" && mergeAuditRetry.entry === "parent-audit-retry",
      `merge-audit phase with intent ${intent} should run parent-audit-retry`,
    );
  }

  const mergeAuditFix = resolveResumeAction({
    phase: "merge-audit",
    force: false,
    failureMessage,
    recovery: {
      intent: "fix-parent-audit",
      cause: "operational",
      attempts: 1,
      madeProgress: false,
    },
  });
  assert(
    mergeAuditFix.type === "run" && mergeAuditFix.entry === "parent-audit-fix",
    "merge-audit phase with intent fix-parent-audit should run parent-audit-fix",
  );

  const mergeAuditWithChildren = resolveResumeAction({
    phase: "merge-audit",
    force: false,
    failureMessage,
    recovery: {
      intent: "continue-rank",
      cause: "transport",
      attempts: 0,
      madeProgress: false,
    },
    currentRankStepIds: ["alpha"],
    childWorktreePaths: { alpha: "/tmp/step-alpha" },
  });
  assert(
    mergeAuditWithChildren.type === "run" && mergeAuditWithChildren.entry === "continue-rank",
    "merge-audit phase with active rank children should continue-rank",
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
