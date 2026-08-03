import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  createProcessGitRunner,
  runGitBestEffort,
  runGitOrThrow,
  type GitRunner,
} from "./git-runner.js";
import { safeRemoveDirectory } from "./layout.js";
import {
  assertPathInsideDishSession,
  childBranchName,
  childWorktreePath,
  dishTreesRoot,
  ensureTreesRootDir,
  isPathInsideDishSession,
  isRegisteredWorktreePath,
  normalizeForCompare,
  parentBranchName,
  parentWorktreePath,
  worktreeBranchAtPath,
  worktreeHasGitMarker,
  worktreePathHoldingBranch,
} from "./paths.js";
import type {
  ChildWorktreeRef,
  ParentWorktreeRef,
  RollbackRankChildrenResult,
  WorktreeContext,
} from "./types.js";
import { commitWorktreeIfDirty } from "./child-commit.js";
import {
  WorktreeBranchHeldError,
  WorktreeGitCommandError,
  WorktreeMergeConflictError,
  WorktreeMergeRecoveryError,
  WorktreeRebaseConflictError,
} from "./types.js";

function resolveContext(ctx: WorktreeContext): WorktreeContext {
  return {
    sourceCheckout: resolve(ctx.sourceCheckout),
    dishSessionDir: resolve(ctx.dishSessionDir),
    sessionId: ctx.sessionId,
  };
}

function listWorktrees(git: GitRunner, sourceCheckout: string): string {
  return runGitOrThrow(git, sourceCheckout, ["worktree", "list", "--porcelain"]).stdout;
}

function pruneWorktrees(git: GitRunner, sourceCheckout: string): void {
  runGitBestEffort(git, sourceCheckout, ["worktree", "prune"]);
}

function removeDirectoryIfPresent(containmentRoot: string, path: string): void {
  safeRemoveDirectory(containmentRoot, path);
}

function removeRegisteredWorktree(
  git: GitRunner,
  sourceCheckout: string,
  containmentRoot: string,
  worktreePath: string,
): void {
  const listed = listWorktrees(git, sourceCheckout);
  if (!isRegisteredWorktreePath(listed, worktreePath)) {
    removeDirectoryIfPresent(containmentRoot, worktreePath);
    pruneWorktrees(git, sourceCheckout);
    return;
  }
  const removeResult = runGitBestEffort(git, sourceCheckout, [
    "worktree",
    "remove",
    "--force",
    worktreePath,
  ]);
  if (removeResult.exitCode !== 0) {
    throw new WorktreeGitCommandError(
      "worktree remove --force",
      removeResult.exitCode,
      removeResult.stderr.trim() || "git worktree remove failed",
    );
  }
  removeDirectoryIfPresent(containmentRoot, worktreePath);
  pruneWorktrees(git, sourceCheckout);
}

function deleteBranchBestEffort(git: GitRunner, sourceCheckout: string, branch: string): void {
  runGitBestEffort(git, sourceCheckout, ["branch", "-D", branch]);
}

function isWorktreeUsable(
  git: GitRunner,
  sourceCheckout: string,
  worktreePath: string,
  expectedBranch?: string,
): boolean {
  const listed = listWorktrees(git, sourceCheckout);
  if (!isRegisteredWorktreePath(listed, worktreePath) || !worktreeHasGitMarker(worktreePath)) {
    return false;
  }
  if (!expectedBranch) {
    return true;
  }
  return worktreeBranchAtPath(listed, worktreePath) === expectedBranch;
}

function healStaleWorktreeRegistration(
  git: GitRunner,
  sourceCheckout: string,
  containmentRoot: string,
  worktreePath: string,
): void {
  if (isWorktreeUsable(git, sourceCheckout, worktreePath)) {
    return;
  }
  removeRegisteredWorktree(git, sourceCheckout, containmentRoot, worktreePath);
}

function releaseBranchHolderOrThrow(
  git: GitRunner,
  sourceCheckout: string,
  dishSessionDir: string,
  branch: string,
  targetPath: string,
): void {
  const holder = worktreePathHoldingBranch(listWorktrees(git, sourceCheckout), branch);
  if (holder === null || normalizeForCompare(holder) === normalizeForCompare(targetPath)) {
    return;
  }
  if (isPathInsideDishSession(dishSessionDir, holder)) {
    removeRegisteredWorktree(git, sourceCheckout, dishSessionDir, holder);
    return;
  }
  throw new WorktreeBranchHeldError(branch, holder, sourceCheckout);
}

function addWorktreeFromBranch(
  git: GitRunner,
  sourceCheckout: string,
  dishSessionDir: string,
  worktreePath: string,
  branch: string,
): void {
  const branchExists =
    runGitBestEffort(git, sourceCheckout, ["show-ref", "--verify", `refs/heads/${branch}`])
      .exitCode === 0;

  if (branchExists) {
    releaseBranchHolderOrThrow(git, sourceCheckout, dishSessionDir, branch, worktreePath);
    runGitOrThrow(git, sourceCheckout, ["worktree", "add", worktreePath, branch]);
  } else {
    runGitOrThrow(git, sourceCheckout, ["worktree", "add", "-b", branch, worktreePath, "HEAD"]);
  }
}

function assertParentWorktreeClean(git: GitRunner, parentPath: string): void {
  const status = runGitOrThrow(git, parentPath, ["status", "--porcelain"]);
  if (status.stdout.trim() !== "") {
    throw new WorktreeMergeRecoveryError(parentPath, status.stdout);
  }
}

function mergeInProgress(git: GitRunner, parentPath: string): boolean {
  return runGitBestEffort(git, parentPath, ["rev-parse", "-q", "MERGE_HEAD"]).exitCode === 0;
}

function recoverParentAfterFailedMerge(
  git: GitRunner,
  parentPath: string,
  abortDetail: string,
): void {
  if (mergeInProgress(git, parentPath)) {
    const abortResult = runGitBestEffort(git, parentPath, ["merge", "--abort"]);
    if (abortResult.exitCode !== 0) {
      throw new WorktreeMergeRecoveryError(
        parentPath,
        abortResult.stderr.trim() || abortDetail,
      );
    }
  }
  assertParentWorktreeClean(git, parentPath);
}

export function ensureParentWorktree(
  ctx: WorktreeContext,
  git: GitRunner = createProcessGitRunner(),
): ParentWorktreeRef {
  const resolved = resolveContext(ctx);
  assertPathInsideDishSession(resolved.dishSessionDir, resolved.dishSessionDir);
  ensureTreesRootDir(resolved.dishSessionDir);

  const path = parentWorktreePath(resolved.dishSessionDir);
  const branch = parentBranchName(resolved.sessionId);

  if (isWorktreeUsable(git, resolved.sourceCheckout, path, branch)) {
    return { path, branch };
  }

  healStaleWorktreeRegistration(git, resolved.sourceCheckout, resolved.dishSessionDir, path);
  addWorktreeFromBranch(git, resolved.sourceCheckout, resolved.dishSessionDir, path, branch);

  return { path, branch };
}

function isRecordedParentPathValid(
  git: GitRunner,
  ctx: WorktreeContext,
  recordedPath: string,
  expectedBranch: string,
): boolean {
  const candidate = resolve(recordedPath);
  if (normalizeForCompare(candidate) === normalizeForCompare(ctx.sourceCheckout)) {
    return false;
  }
  if (!isPathInsideDishSession(ctx.dishSessionDir, candidate)) {
    return false;
  }
  const treesRoot = dishTreesRoot(ctx.dishSessionDir);
  if (!isPathInsideDishSession(ctx.dishSessionDir, treesRoot)) {
    return false;
  }
  if (!isWorktreeUsable(git, ctx.sourceCheckout, candidate)) {
    return false;
  }
  const branchAtPath = worktreeBranchAtPath(listWorktrees(git, ctx.sourceCheckout), candidate);
  return branchAtPath === expectedBranch;
}

export function ensureRecordedParentWorktree(
  ctx: WorktreeContext,
  recordedPath: string | null | undefined,
  git: GitRunner = createProcessGitRunner(),
): ParentWorktreeRef {
  const resolved = resolveContext(ctx);
  const expectedBranch = parentBranchName(resolved.sessionId);
  if (recordedPath && isRecordedParentPathValid(git, resolved, recordedPath, expectedBranch)) {
    return { path: resolve(recordedPath), branch: expectedBranch };
  }
  return ensureParentWorktree(resolved, git);
}

function revParse(git: GitRunner, cwd: string, ref: string): string {
  return runGitOrThrow(git, cwd, ["rev-parse", ref]).stdout.trim();
}

export function childNeedsRebaseOntoParent(
  git: GitRunner,
  parentPath: string,
  parentBranch: string,
  childBranch: string,
): boolean {
  const parentTip = revParse(git, parentPath, parentBranch);
  const mergeBase = runGitOrThrow(git, parentPath, ["merge-base", parentBranch, childBranch])
    .stdout.trim();
  return mergeBase !== parentTip;
}

export function rebaseChildOntoParentIfStale(
  ctx: WorktreeContext,
  stepId: string,
  git: GitRunner = createProcessGitRunner(),
): "already-current" | "rebased" {
  const resolved = resolveContext(ctx);
  const parent = ensureParentWorktree(resolved, git);
  const child = ensureChildWorktree(resolved, stepId, git);

  if (!childNeedsRebaseOntoParent(git, parent.path, parent.branch, child.branch)) {
    return "already-current";
  }

  commitWorktreeIfDirty(child.path, `child: sync before rebase step ${stepId}`, git);

  const rebaseResult = runGitBestEffort(git, child.path, ["rebase", parent.branch]);
  if (rebaseResult.exitCode === 0) {
    return "rebased";
  }

  const abortResult = runGitBestEffort(git, child.path, ["rebase", "--abort"]);
  if (abortResult.exitCode !== 0) {
    throw new WorktreeMergeRecoveryError(
      child.path,
      `rebase --abort failed for step "${stepId}" after a conflicted rebase onto "${parent.branch}"; the child may be mid-rebase on a detached HEAD: ${abortResult.stderr.trim() || "unknown error"}`,
    );
  }
  throw new WorktreeRebaseConflictError(stepId, child.path, parent.branch);
}

export function ensureChildWorktree(
  ctx: WorktreeContext,
  stepId: string,
  git: GitRunner = createProcessGitRunner(),
): ChildWorktreeRef {
  const resolved = resolveContext(ctx);
  const parent = ensureParentWorktree(resolved, git);
  const path = childWorktreePath(resolved.dishSessionDir, stepId);
  const branch = childBranchName(resolved.sessionId, stepId);

  if (isWorktreeUsable(git, resolved.sourceCheckout, path, branch)) {
    return { stepId, path, branch };
  }

  healStaleWorktreeRegistration(git, resolved.sourceCheckout, resolved.dishSessionDir, path);

  const branchExists =
    runGitBestEffort(git, resolved.sourceCheckout, ["show-ref", "--verify", `refs/heads/${branch}`])
      .exitCode === 0;

  if (branchExists) {
    releaseBranchHolderOrThrow(
      git,
      resolved.sourceCheckout,
      resolved.dishSessionDir,
      branch,
      path,
    );
    runGitOrThrow(git, resolved.sourceCheckout, ["worktree", "add", path, branch]);
  } else {
    runGitOrThrow(git, resolved.sourceCheckout, [
      "worktree",
      "add",
      "-b",
      branch,
      path,
      parent.branch,
    ]);
  }

  return { stepId, path, branch };
}

export function mergeChildIntoParent(
  ctx: WorktreeContext,
  stepId: string,
  git: GitRunner = createProcessGitRunner(),
): void {
  const resolved = resolveContext(ctx);
  const parent = ensureParentWorktree(resolved, git);
  const child = ensureChildWorktree(resolved, stepId, git);

  commitWorktreeIfDirty(
    parent.path,
    `parent: sync before merge step ${stepId}`,
    git,
  );

  const mergeResult = runGitBestEffort(git, parent.path, ["merge", "--no-edit", child.branch]);
  if (mergeResult.exitCode === 0) {
    return;
  }

  recoverParentAfterFailedMerge(git, parent.path, mergeResult.stderr);
  throw new WorktreeMergeConflictError(stepId, parent.path, child.branch);
}

export function removeChildWorktree(
  ctx: WorktreeContext,
  stepId: string,
  git: GitRunner = createProcessGitRunner(),
): void {
  const resolved = resolveContext(ctx);
  const path = childWorktreePath(resolved.dishSessionDir, stepId);
  const branch = childBranchName(resolved.sessionId, stepId);

  removeRegisteredWorktree(git, resolved.sourceCheckout, resolved.dishSessionDir, path);
  deleteBranchBestEffort(git, resolved.sourceCheckout, branch);
}

export function rollbackRankChildren(
  ctx: WorktreeContext,
  stepIds: readonly string[],
  git: GitRunner = createProcessGitRunner(),
): RollbackRankChildrenResult {
  const removedStepIds: string[] = [];
  const failedStepIds: string[] = [];

  for (const stepId of stepIds) {
    try {
      removeChildWorktree(ctx, stepId, git);
      removedStepIds.push(stepId);
    } catch {
      failedStepIds.push(stepId);
    }
  }

  return { removedStepIds, failedStepIds };
}
