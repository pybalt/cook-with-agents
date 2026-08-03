import { existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { createProcessGitRunner, runGitBestEffort, runGitOrThrow, } from "./git-runner.js";
import { assertPathInsideDishSession, childBranchName, childWorktreePath, ensureTreesRootDir, isPathInsideDishSession, isRegisteredWorktreePath, parentBranchName, parentWorktreePath, worktreeHasGitMarker, worktreePathHoldingBranch, } from "./paths.js";
import { commitWorktreeIfDirty } from "./child-commit.js";
import { WorktreeBranchHeldError, WorktreeMergeConflictError, WorktreeMergeRecoveryError, WorktreeRebaseConflictError, } from "./types.js";
function resolveContext(ctx) {
    return {
        sourceCheckout: resolve(ctx.sourceCheckout),
        dishSessionDir: resolve(ctx.dishSessionDir),
        sessionId: ctx.sessionId,
    };
}
function listWorktrees(git, sourceCheckout) {
    return runGitOrThrow(git, sourceCheckout, ["worktree", "list", "--porcelain"]).stdout;
}
function pruneWorktrees(git, sourceCheckout) {
    runGitBestEffort(git, sourceCheckout, ["worktree", "prune"]);
}
function removeDirectoryIfPresent(path) {
    if (!existsSync(path)) {
        return;
    }
    rmSync(path, { recursive: true, force: true });
}
function removeRegisteredWorktree(git, sourceCheckout, worktreePath) {
    const listed = listWorktrees(git, sourceCheckout);
    if (!isRegisteredWorktreePath(listed, worktreePath)) {
        removeDirectoryIfPresent(worktreePath);
        pruneWorktrees(git, sourceCheckout);
        return;
    }
    runGitBestEffort(git, sourceCheckout, ["worktree", "remove", "--force", worktreePath]);
    removeDirectoryIfPresent(worktreePath);
    pruneWorktrees(git, sourceCheckout);
}
function deleteBranchBestEffort(git, sourceCheckout, branch) {
    runGitBestEffort(git, sourceCheckout, ["branch", "-D", branch]);
}
function isWorktreeUsable(git, sourceCheckout, worktreePath) {
    const listed = listWorktrees(git, sourceCheckout);
    return isRegisteredWorktreePath(listed, worktreePath) && worktreeHasGitMarker(worktreePath);
}
function healStaleWorktreeRegistration(git, sourceCheckout, worktreePath) {
    if (isWorktreeUsable(git, sourceCheckout, worktreePath)) {
        return;
    }
    removeRegisteredWorktree(git, sourceCheckout, worktreePath);
}
function releaseBranchHolderOrThrow(git, sourceCheckout, dishSessionDir, branch, targetPath) {
    const holder = worktreePathHoldingBranch(listWorktrees(git, sourceCheckout), branch);
    if (holder === null || holder === resolve(targetPath)) {
        return;
    }
    if (isPathInsideDishSession(dishSessionDir, holder)) {
        removeRegisteredWorktree(git, sourceCheckout, holder);
        return;
    }
    throw new WorktreeBranchHeldError(branch, holder, sourceCheckout);
}
function addWorktreeFromBranch(git, sourceCheckout, dishSessionDir, worktreePath, branch) {
    const branchExists = runGitBestEffort(git, sourceCheckout, ["show-ref", "--verify", `refs/heads/${branch}`])
        .exitCode === 0;
    if (branchExists) {
        releaseBranchHolderOrThrow(git, sourceCheckout, dishSessionDir, branch, worktreePath);
        runGitOrThrow(git, sourceCheckout, ["worktree", "add", worktreePath, branch]);
    }
    else {
        runGitOrThrow(git, sourceCheckout, ["worktree", "add", "-b", branch, worktreePath, "HEAD"]);
    }
}
function assertParentWorktreeClean(git, parentPath) {
    const status = runGitOrThrow(git, parentPath, ["status", "--porcelain"]);
    if (status.stdout.trim() !== "") {
        throw new WorktreeMergeRecoveryError(parentPath, status.stdout);
    }
}
function mergeInProgress(git, parentPath) {
    return runGitBestEffort(git, parentPath, ["rev-parse", "-q", "MERGE_HEAD"]).exitCode === 0;
}
function recoverParentAfterFailedMerge(git, parentPath, abortDetail) {
    if (mergeInProgress(git, parentPath)) {
        const abortResult = runGitBestEffort(git, parentPath, ["merge", "--abort"]);
        if (abortResult.exitCode !== 0) {
            throw new WorktreeMergeRecoveryError(parentPath, abortResult.stderr.trim() || abortDetail);
        }
    }
    assertParentWorktreeClean(git, parentPath);
}
export function ensureParentWorktree(ctx, git = createProcessGitRunner()) {
    const resolved = resolveContext(ctx);
    assertPathInsideDishSession(resolved.dishSessionDir, resolved.dishSessionDir);
    ensureTreesRootDir(resolved.dishSessionDir);
    const path = parentWorktreePath(resolved.dishSessionDir);
    const branch = parentBranchName(resolved.sessionId);
    if (isWorktreeUsable(git, resolved.sourceCheckout, path)) {
        return { path, branch };
    }
    healStaleWorktreeRegistration(git, resolved.sourceCheckout, path);
    addWorktreeFromBranch(git, resolved.sourceCheckout, resolved.dishSessionDir, path, branch);
    return { path, branch };
}
function revParse(git, cwd, ref) {
    return runGitOrThrow(git, cwd, ["rev-parse", ref]).stdout.trim();
}
export function childNeedsRebaseOntoParent(git, parentPath, parentBranch, childBranch) {
    const parentTip = revParse(git, parentPath, parentBranch);
    const mergeBase = runGitOrThrow(git, parentPath, ["merge-base", parentBranch, childBranch])
        .stdout.trim();
    return mergeBase !== parentTip;
}
export function rebaseChildOntoParentIfStale(ctx, stepId, git = createProcessGitRunner()) {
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
    runGitBestEffort(git, child.path, ["rebase", "--abort"]);
    throw new WorktreeRebaseConflictError(stepId, child.path, parent.branch);
}
export function ensureChildWorktree(ctx, stepId, git = createProcessGitRunner()) {
    const resolved = resolveContext(ctx);
    const parent = ensureParentWorktree(resolved, git);
    const path = childWorktreePath(resolved.dishSessionDir, stepId);
    const branch = childBranchName(resolved.sessionId, stepId);
    if (isWorktreeUsable(git, resolved.sourceCheckout, path)) {
        return { stepId, path, branch };
    }
    healStaleWorktreeRegistration(git, resolved.sourceCheckout, path);
    const branchExists = runGitBestEffort(git, resolved.sourceCheckout, ["show-ref", "--verify", `refs/heads/${branch}`])
        .exitCode === 0;
    if (branchExists) {
        releaseBranchHolderOrThrow(git, resolved.sourceCheckout, resolved.dishSessionDir, branch, path);
        runGitOrThrow(git, resolved.sourceCheckout, ["worktree", "add", path, branch]);
    }
    else {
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
export function mergeChildIntoParent(ctx, stepId, git = createProcessGitRunner()) {
    const resolved = resolveContext(ctx);
    const parent = ensureParentWorktree(resolved, git);
    const child = ensureChildWorktree(resolved, stepId, git);
    commitWorktreeIfDirty(parent.path, `parent: sync before merge step ${stepId}`, git);
    const mergeResult = runGitBestEffort(git, parent.path, ["merge", "--no-edit", child.branch]);
    if (mergeResult.exitCode === 0) {
        return;
    }
    recoverParentAfterFailedMerge(git, parent.path, mergeResult.stderr);
    throw new WorktreeMergeConflictError(stepId, parent.path, child.branch);
}
export function removeChildWorktree(ctx, stepId, git = createProcessGitRunner()) {
    const resolved = resolveContext(ctx);
    const path = childWorktreePath(resolved.dishSessionDir, stepId);
    const branch = childBranchName(resolved.sessionId, stepId);
    removeRegisteredWorktree(git, resolved.sourceCheckout, path);
    deleteBranchBestEffort(git, resolved.sourceCheckout, branch);
}
export function rollbackRankChildren(ctx, stepIds, git = createProcessGitRunner()) {
    const removedStepIds = [];
    const failedStepIds = [];
    for (const stepId of stepIds) {
        try {
            removeChildWorktree(ctx, stepId, git);
            removedStepIds.push(stepId);
        }
        catch {
            failedStepIds.push(stepId);
        }
    }
    return { removedStepIds, failedStepIds };
}
//# sourceMappingURL=lifecycle.js.map