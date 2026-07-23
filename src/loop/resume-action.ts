import type { Phase, SessionState, Verdict } from "../types/types.js";

export type LoopEntry = "new-slice" | "test-cycle" | "fix-on-child" | "continue-rank";

export type ResumeAction =
  | { type: "exit"; exitCode: 0; message: string }
  | { type: "exit"; exitCode: 1; message: string }
  | { type: "run"; entry: LoopEntry };

export interface ResumeInput {
  phase: Phase;
  lastVerdict?: Verdict;
  force: boolean;
  failureMessage: string;
  currentRankId?: string;
  currentRankStepIds?: string[];
  childWorktreePaths?: Record<string, string>;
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

export function resolveResumeAction(input: ResumeInput): ResumeAction {
  const {
    phase,
    force,
    failureMessage,
    currentRankId,
    currentRankStepIds,
    childWorktreePaths,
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

  if (phase === "recovery") {
    return { type: "run", entry: "new-slice" };
  }

  if (phase === "fix") {
    if (currentRankId && childWorktreePaths?.[currentRankId]) {
      return { type: "run", entry: "fix-on-child" };
    }
    return { type: "run", entry: "test-cycle" };
  }

  if (phase === "test" || phase === "review") {
    return { type: "run", entry: "test-cycle" };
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
