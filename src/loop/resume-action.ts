import type { Phase, RecoveryIntent, RecoveryState, SessionState, Verdict } from "../types/types.js";

export type LoopEntry =
  | "new-slice"
  | "test-cycle"
  | "fix-on-child"
  | "fix-on-parent"
  | "continue-rank"
  | "parent-audit-retry"
  | "parent-audit-fix";

export type ResumeAction =
  | { type: "exit"; exitCode: 0; message: string }
  | { type: "exit"; exitCode: 1; message: string }
  | { type: "run"; entry: LoopEntry };

export interface ResumeInput {
  phase: Phase;
  lastVerdict?: Verdict;
  force: boolean;
  failureMessage: string;
  recovery?: RecoveryState;
  currentRankId?: string;
  currentRankStepIds?: string[];
  childWorktreePaths?: Record<string, string>;
  parentWorktreePath?: string;
}

function hasActiveRankChildren(input: ResumeInput): boolean {
  if (input.currentRankStepIds && input.currentRankStepIds.length > 0) {
    return true;
  }
  if (input.currentRankId && input.childWorktreePaths?.[input.currentRankId]) {
    return true;
  }
  return Object.keys(input.childWorktreePaths ?? {}).length > 0;
}

export function loopEntryFromRecoveryIntent(intent: RecoveryIntent): LoopEntry {
  switch (intent) {
    case "continue-rank":
    case "retry-child-audit":
      return "continue-rank";
    case "retry-parent-audit":
      return "parent-audit-retry";
    case "fix-parent-audit":
      return "parent-audit-fix";
    case "fix-on-parent":
      return "fix-on-parent";
    case "retry-plating":
      return "test-cycle";
    case "replan":
      return "new-slice";
  }
}

function resolveRecoveryIntentLegacy(input: ResumeInput): RecoveryIntent {
  if (hasActiveRankChildren(input)) {
    return "continue-rank";
  }
  if (
    input.lastVerdict === "FAIL" &&
    !hasActiveRankChildren(input) &&
    input.parentWorktreePath
  ) {
    return "fix-on-parent";
  }
  return "replan";
}

function resolveRecoveryLoopEntry(input: ResumeInput): LoopEntry {
  const intent = input.recovery?.intent ?? resolveRecoveryIntentLegacy(input);
  return loopEntryFromRecoveryIntent(intent);
}

export function resolveResumeAction(input: ResumeInput): ResumeAction {
  const {
    phase,
    force,
    failureMessage,
    currentRankId,
    currentRankStepIds,
    childWorktreePaths,
    parentWorktreePath,
  } = input;

  if (phase === "done") {
    return {
      type: "exit",
      exitCode: 0,
      message: "Session is complete — all plan items are done. Nothing to resume.",
    };
  }

  if (phase === "failed") {
    if (!force) {
      return { type: "exit", exitCode: 1, message: failureMessage };
    }
    return { type: "run", entry: "new-slice" };
  }

  if (force) {
    return { type: "run", entry: "new-slice" };
  }

  if (phase === "recovery") {
    return { type: "run", entry: resolveRecoveryLoopEntry(input) };
  }

  if (phase === "fix") {
    if (input.recovery?.intent === "fix-parent-audit") {
      return { type: "run", entry: "parent-audit-fix" };
    }
    if (currentRankId && childWorktreePaths?.[currentRankId]) {
      return { type: "run", entry: "fix-on-child" };
    }
    if (parentWorktreePath || (currentRankStepIds && currentRankStepIds.length > 0)) {
      return { type: "run", entry: "fix-on-parent" };
    }
    return { type: "run", entry: "test-cycle" };
  }

  if (phase === "test" || phase === "review") {
    return { type: "run", entry: "test-cycle" };
  }

  if (
    phase === "merge-audit" &&
    (input.recovery?.intent === "fix-parent-audit" ||
      input.recovery?.intent === "retry-parent-audit")
  ) {
    return {
      type: "run",
      entry: loopEntryFromRecoveryIntent(input.recovery.intent),
    };
  }

  if (
    (phase === "rank" || phase === "implement" || phase === "merge-audit") &&
    hasActiveRankChildren({ phase, force, failureMessage, currentRankId, currentRankStepIds, childWorktreePaths })
  ) {
    return { type: "run", entry: "continue-rank" };
  }

  return { type: "run", entry: "new-slice" };
}

export function formatResumeFailureMessage(
  reviewBody: string,
  session: Pick<SessionState, "lastVerdict" | "fixAttempts" | "sliceIndex">,
  maxFixAttemptsPerSlice: number,
): string {
  const lines = ["Session failed and cannot be resumed without --force."];

  if (reviewBody.includes("Fix attempts exhausted")) {
    lines.push(
      `Reason: reached max fix attempts (${maxFixAttemptsPerSlice}) for slice ${session.sliceIndex}.`,
    );
  } else if (/BLOCKED:/m.test(reviewBody)) {
    const match = reviewBody.match(/^\s*(BLOCKED:.*)$/m);
    lines.push(`Reason: ${match?.[1]?.trim() ?? "BLOCKED (see REVIEW.md)"}`);
  } else if (session.lastVerdict) {
    lines.push(`Reason: last review verdict was ${session.lastVerdict}.`);
  } else {
    lines.push("Reason: see REVIEW.md for details.");
  }

  const excerpt = reviewBody.trim();
  if (excerpt) {
    const truncated = excerpt.length > 400 ? `${excerpt.slice(0, 400)}…` : excerpt;
    lines.push("", "Last review excerpt:", truncated);
  }

  return lines.join("\n");
}
