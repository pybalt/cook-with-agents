import {
  createProcessGitRunner,
  parentBranchName,
  runGitBestEffort,
  type GitRunner,
} from "./worktrees/index.js";
import type { SessionState } from "../types/types.js";
import { normalizeSourceCheckoutPath } from "./service-summary.js";
import { verifySourceCheckoutBirth } from "./state.js";

export interface IntegrateSuccess {
  status: "success";
}

export interface IntegrateConflict {
  status: "conflict";
  conflictPaths: string[];
}

export interface IntegrateError {
  status: "error";
  message: string;
  dirtyPaths?: string[];
}

export type IntegrateResult = IntegrateSuccess | IntegrateConflict | IntegrateError;

function mergeInProgress(git: GitRunner, cwd: string): boolean {
  return runGitBestEffort(git, cwd, ["rev-parse", "-q", "MERGE_HEAD"]).exitCode === 0;
}

function abortMergeIfNeeded(git: GitRunner, cwd: string): void {
  if (mergeInProgress(git, cwd)) {
    runGitBestEffort(git, cwd, ["merge", "--abort"]);
  }
}

function listConflictPaths(git: GitRunner, cwd: string): string[] {
  const result = runGitBestEffort(git, cwd, [
    "diff",
    "--name-only",
    "--diff-filter=U",
  ]);
  if (result.exitCode !== 0) {
    return [];
  }
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function parentBranchExists(
  git: GitRunner,
  sourceCheckout: string,
  branch: string,
): boolean {
  return (
    runGitBestEffort(git, sourceCheckout, [
      "show-ref",
      "--verify",
      `refs/heads/${branch}`,
    ]).exitCode === 0
  );
}

function parsePorcelainPaths(stdout: string): string[] {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0)
    .map((line) => line.slice(3).trim());
}

export function integrateParentIntoSourceCheckout(
  session: SessionState,
  git: GitRunner = createProcessGitRunner(),
): IntegrateResult {
  if (session.phase !== "done") {
    return {
      status: "error",
      message: `Dish must be phase=done before integrate (current phase=${session.phase})`,
    };
  }

  if (!session.parentWorktreePath) {
    return {
      status: "error",
      message: "Dish has no parent worktree path — nothing to integrate",
    };
  }

  const sourceCheckout = normalizeSourceCheckoutPath(session);
  if (!sourceCheckout) {
    return {
      status: "error",
      message: "Dish has no sourceCheckoutPath — cannot integrate",
    };
  }

  const birthMismatch = verifySourceCheckoutBirth(session, sourceCheckout, git);
  if (birthMismatch) {
    return {
      status: "error",
      message: birthMismatch,
    };
  }

  const branch = parentBranchName(session.sessionId);

  if (!parentBranchExists(git, sourceCheckout, branch)) {
    return {
      status: "error",
      message: `Parent branch "${branch}" not found in source checkout`,
    };
  }

  if (mergeInProgress(git, sourceCheckout)) {
    return {
      status: "error",
      message:
        "Source checkout has a merge in progress — resolve it or run `git merge --abort` yourself before running `cook integrate`",
    };
  }

  const status = runGitBestEffort(git, sourceCheckout, ["status", "--porcelain"]);
  if (status.exitCode !== 0) {
    return {
      status: "error",
      message: status.stderr.trim() || "git status failed before merge",
    };
  }

  const dirtyPaths = parsePorcelainPaths(status.stdout);
  if (dirtyPaths.length > 0) {
    return {
      status: "error",
      message: "Source checkout has uncommitted changes — commit or stash before integrate",
      dirtyPaths,
    };
  }

  const mergeResult = runGitBestEffort(git, sourceCheckout, [
    "merge",
    "--no-edit",
    branch,
  ]);

  if (mergeResult.exitCode === 0) {
    return { status: "success" };
  }

  const conflictPaths = listConflictPaths(git, sourceCheckout);
  abortMergeIfNeeded(git, sourceCheckout);

  if (conflictPaths.length > 0) {
    return { status: "conflict", conflictPaths };
  }

  return {
    status: "error",
    message: mergeResult.stderr.trim() || "merge failed",
  };
}

export function formatIntegrateConflictMessage(result: IntegrateConflict): string {
  const lines = ["Merge conflict — parent worktree left intact for retry.", ""];
  lines.push("Conflict paths:");
  for (const conflictPath of result.conflictPaths) {
    lines.push(`  ${conflictPath}`);
  }
  return lines.join("\n");
}
