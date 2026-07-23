import { runGitBestEffort, runGitOrThrow, createProcessGitRunner, type GitRunner } from "./git-runner.js";

export function commitWorktreeIfDirty(
  worktreePath: string,
  message: string,
  git: GitRunner = createProcessGitRunner(),
): boolean {
  const status = runGitBestEffort(git, worktreePath, ["status", "--porcelain"]);
  if (status.stdout.trim() === "") {
    return false;
  }
  runGitOrThrow(git, worktreePath, ["add", "-A"]);
  runGitOrThrow(git, worktreePath, ["commit", "-m", message]);
  return true;
}

export function commitChildWorktreeIfDirty(
  childPath: string,
  stepId: string,
  git: GitRunner = createProcessGitRunner(),
): boolean {
  return commitWorktreeIfDirty(childPath, `cook: step ${stepId}`, git);
}
