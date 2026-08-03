import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { commitWorktreeIfDirty } from "./child-commit.js";
import { runGitBestEffort, runGitOrThrow } from "./git-runner.js";
import { probeLayout } from "./layout.js";
import { isRegisteredWorktreePath, worktreeHasGitMarker, } from "./paths.js";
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
function ensureTreesRoot(layout) {
    mkdirSync(layout.treesRoot, { recursive: true });
    layout.assertPathInsideSession(layout.treesRoot);
    return layout.treesRoot;
}
function assertSandboxContained(probeDir, probeId, sandboxPath) {
    probeLayout(probeDir, probeId).assertPathInsideSession(sandboxPath);
}
export function ensureSandboxWorktree(sourceCheckout, probeDir, probeId, angleId, git) {
    const resolvedSource = resolve(sourceCheckout);
    const layout = probeLayout(probeDir, probeId);
    ensureTreesRoot(layout);
    const path = layout.childPath(angleId);
    const branch = layout.branchName(angleId);
    if (isWorktreeUsable(git, resolvedSource, path)) {
        return { angleId, path, branch };
    }
    healStaleWorktreeRegistration(git, resolvedSource, path);
    const branchExists = runGitBestEffort(git, resolvedSource, ["show-ref", "--verify", `refs/heads/${branch}`])
        .exitCode === 0;
    if (branchExists) {
        runGitOrThrow(git, resolvedSource, ["worktree", "add", path, branch]);
    }
    else {
        runGitOrThrow(git, resolvedSource, ["worktree", "add", "-b", branch, path, "HEAD"]);
    }
    return { angleId, path, branch };
}
export function commitSandboxIfDirty(probeDir, probeId, sandboxPath, message, git) {
    assertSandboxContained(probeDir, probeId, sandboxPath);
    return commitWorktreeIfDirty(sandboxPath, message, git);
}
export function captureSandboxDiff(probeDir, probeId, sandboxPath, baseCommit, git) {
    assertSandboxContained(probeDir, probeId, sandboxPath);
    commitWorktreeIfDirty(sandboxPath, "probe: sandbox capture", git);
    return runGitOrThrow(git, sandboxPath, ["diff", `${baseCommit}..HEAD`]).stdout;
}
export function removeSandboxWorktree(sourceCheckout, probeDir, probeId, angleId, git) {
    const resolvedSource = resolve(sourceCheckout);
    const layout = probeLayout(probeDir, probeId);
    const path = layout.childPath(angleId);
    const branch = layout.branchName(angleId);
    removeRegisteredWorktree(git, resolvedSource, path);
    deleteBranchBestEffort(git, resolvedSource, branch);
}
export function listOrphanSandboxIds(probeDir, liveAngleIds) {
    const layout = probeLayout(probeDir, "unused");
    const live = new Set(liveAngleIds);
    if (!existsSync(layout.treesRoot)) {
        return [];
    }
    const orphans = [];
    for (const entry of readdirSync(layout.treesRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) {
            continue;
        }
        if (!live.has(entry.name)) {
            orphans.push(entry.name);
        }
    }
    return orphans;
}
//# sourceMappingURL=probe-lifecycle.js.map