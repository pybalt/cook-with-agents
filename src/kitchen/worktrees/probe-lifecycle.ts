import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { commitWorktreeIfDirty } from "./child-commit.js";
import { runGitBestEffort, runGitOrThrow, type GitRunner } from "./git-runner.js";
import { probeLayout, safeRemoveDirectory } from "./layout.js";
import {
  isRegisteredWorktreePath,
  normalizeForCompare,
  worktreeBranchAtPath,
  worktreeHasGitMarker,
  worktreePathHoldingBranch,
} from "./paths.js";
import { WorktreeBranchHeldError, WorktreeGitCommandError } from "./types.js";

export interface SandboxWorktreeRef {
  angleId: string;
  path: string;
  branch: string;
}

export interface EnsureSandboxOptions {
  force?: boolean;
}

function listWorktrees(git: GitRunner, sourceCheckout: string): string {
  return runGitOrThrow(git, sourceCheckout, ["worktree", "list", "--porcelain"]).stdout;
}

function listWorktreesBestEffort(git: GitRunner, sourceCheckout: string): string | null {
  try {
    return listWorktrees(git, sourceCheckout);
  } catch {
    return null;
  }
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
  const listed = listWorktreesBestEffort(git, sourceCheckout);
  if (listed !== null && !isRegisteredWorktreePath(listed, worktreePath)) {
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

function isPathInsideProbeSession(probeDir: string, probeId: string, targetPath: string): boolean {
  try {
    probeLayout(probeDir, probeId).assertPathInsideSession(targetPath);
    return true;
  } catch {
    return false;
  }
}

function releaseBranchHolderOrThrow(
  git: GitRunner,
  sourceCheckout: string,
  probeDir: string,
  probeId: string,
  branch: string,
  targetPath: string,
): void {
  const holder = worktreePathHoldingBranch(listWorktrees(git, sourceCheckout), branch);
  if (holder === null || normalizeForCompare(holder) === normalizeForCompare(targetPath)) {
    return;
  }
  if (isPathInsideProbeSession(probeDir, probeId, holder)) {
    removeRegisteredWorktree(git, sourceCheckout, probeDir, holder);
    return;
  }
  throw new WorktreeBranchHeldError(branch, holder, sourceCheckout);
}

function ensureTreesRoot(layout: ReturnType<typeof probeLayout>): string {
  mkdirSync(layout.treesRoot, { recursive: true });
  layout.assertPathInsideSession(layout.treesRoot);
  return layout.treesRoot;
}

function assertSandboxContained(probeDir: string, probeId: string, sandboxPath: string): void {
  probeLayout(probeDir, probeId).assertPathInsideSession(sandboxPath);
}

function isSandboxUsable(
  git: GitRunner,
  sourceCheckout: string,
  probeDir: string,
  probeId: string,
  path: string,
  branch: string,
): boolean {
  if (!existsSync(path) || !worktreeHasGitMarker(path)) {
    return false;
  }
  if (!isPathInsideProbeSession(probeDir, probeId, path)) {
    return false;
  }
  const listed = listWorktreesBestEffort(git, sourceCheckout);
  if (listed === null || !isRegisteredWorktreePath(listed, path)) {
    return false;
  }
  return worktreeBranchAtPath(listed, path) === branch;
}

export function ensureSandboxWorktree(
  sourceCheckout: string,
  probeDir: string,
  probeId: string,
  angleId: string,
  git: GitRunner,
  options: EnsureSandboxOptions = {},
): SandboxWorktreeRef {
  const resolvedSource = resolve(sourceCheckout);
  const layout = probeLayout(probeDir, probeId);
  ensureTreesRoot(layout);

  const path = layout.childPath(angleId);
  const branch = layout.branchName(angleId);

  if (
    !options.force &&
    isSandboxUsable(git, resolvedSource, probeDir, probeId, path, branch)
  ) {
    const status = runGitBestEffort(git, path, ["status", "--porcelain"]);
    const dirty = status.exitCode !== 0 || status.stdout.trim() !== "";
    if (!dirty) {
      return { angleId, path, branch };
    }
  }

  releaseBranchHolderOrThrow(git, resolvedSource, probeDir, probeId, branch, path);
  if (existsSync(path)) {
    removeRegisteredWorktree(git, resolvedSource, probeDir, path);
  }
  deleteBranchBestEffort(git, resolvedSource, branch);

  runGitOrThrow(git, resolvedSource, ["worktree", "add", "-b", branch, path, "HEAD"]);

  return { angleId, path, branch };
}

export function commitSandboxIfDirty(
  probeDir: string,
  probeId: string,
  sandboxPath: string,
  message: string,
  git: GitRunner,
): boolean {
  assertSandboxContained(probeDir, probeId, sandboxPath);
  return commitWorktreeIfDirty(sandboxPath, message, git);
}

export function captureSandboxDiff(
  probeDir: string,
  probeId: string,
  sandboxPath: string,
  baseCommit: string,
  git: GitRunner,
): string {
  assertSandboxContained(probeDir, probeId, sandboxPath);
  commitWorktreeIfDirty(sandboxPath, "probe: sandbox capture", git);
  return runGitOrThrow(git, sandboxPath, ["diff", `${baseCommit}..HEAD`]).stdout;
}

export function removeSandboxWorktree(
  sourceCheckout: string,
  probeDir: string,
  probeId: string,
  angleId: string,
  git: GitRunner,
): void {
  const resolvedSource = resolve(sourceCheckout);
  const layout = probeLayout(probeDir, probeId);
  const path = layout.childPath(angleId);
  const branch = layout.branchName(angleId);

  removeRegisteredWorktree(git, resolvedSource, probeDir, path);
  deleteBranchBestEffort(git, resolvedSource, branch);
}

export function listOrphanSandboxIds(
  probeDir: string,
  liveAngleIds: readonly string[],
): string[] {
  const layout = probeLayout(probeDir, "unused");
  const live = new Set(liveAngleIds);
  if (!existsSync(layout.treesRoot)) {
    return [];
  }

  const orphans: string[] = [];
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
