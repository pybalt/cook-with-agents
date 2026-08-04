import { runGitBestEffort, runGitOrThrow, createProcessGitRunner, type GitRunner } from "./git-runner.js";

export const HARNESS_COMMIT_PREFIXES = [
  "child: sync before rebase",
  "parent: sync before merge",
  "cook-recovery:",
] as const;

export function commitWorktreeIfDirty(
  worktreePath: string,
  message: string,
  git: GitRunner = createProcessGitRunner(),
): boolean {
  const status = runGitBestEffort(git, worktreePath, ["status", "--porcelain"]);
  if (status.exitCode !== 0) {
    throw new Error(
      status.stderr.trim() || `git status failed in worktree "${worktreePath}"`,
    );
  }
  if (status.stdout.trim() === "") {
    return false;
  }
  runGitOrThrow(git, worktreePath, ["add", "-A"]);
  runGitOrThrow(git, worktreePath, ["commit", "-m", message]);
  return true;
}

export function candidateRecoveryCommitMessage(stepId: string): string {
  return "cook-recovery: candidate step " + stepId;
}

export function commitChildCandidateRecovery(
  childPath: string,
  stepId: string,
  git: GitRunner = createProcessGitRunner(),
): boolean {
  return commitWorktreeIfDirty(childPath, candidateRecoveryCommitMessage(stepId), git);
}

export function commitChildWorktreeIfDirty(
  childPath: string,
  stepId: string,
  git: GitRunner = createProcessGitRunner(),
): boolean {
  return commitWorktreeIfDirty(childPath, "cook: step " + stepId, git);
}
