import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { commitWorktreeIfDirty } from "./child-commit.js";
import { runGitBestEffort, runGitOrThrow, type GitRunner } from "./git-runner.js";
import { probeLayout } from "./layout.js";
import {
  isRegisteredWorktreePath,
  normalizeForCompare,
  worktreePathHoldingBranch,
} from "./paths.js";
import { WorktreeBranchHeldError } from "./types.js";

export interface SandboxWorktreeRef {
  angleId: string;
  path: string;
  branch: string;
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

function runGitQuiet(git: GitRunner, sourceCheckout: string, args: readonly string[]): void {
  try {
    runGitBestEffort(git, sourceCheckout, args);
  } catch {
  }
}

function pruneWorktrees(git: GitRunner, sourceCheckout: string): void {
  runGitQuiet(git, sourceCheckout, ["worktree", "prune"]);
}

function removeDirectoryIfPresent(path: string): void {
  if (!existsSync(path)) {
    return;
  }
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
  }
}

function removeRegisteredWorktree(
  git: GitRunner,
  sourceCheckout: string,
  worktreePath: string,
): void {
  const listed = listWorktreesBestEffort(git, sourceCheckout);
  if (listed !== null && !isRegisteredWorktreePath(listed, worktreePath)) {
    removeDirectoryIfPresent(worktreePath);
    pruneWorktrees(git, sourceCheckout);
    return;
  }
  runGitQuiet(git, sourceCheckout, ["worktree", "remove", "--force", worktreePath]);
  removeDirectoryIfPresent(worktreePath);
  pruneWorktrees(git, sourceCheckout);
}

function deleteBranchBestEffort(git: GitRunner, sourceCheckout: string, branch: string): void {
  runGitQuiet(git, sourceCheckout, ["branch", "-D", branch]);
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
    removeRegisteredWorktree(git, sourceCheckout, holder);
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

export function ensureSandboxWorktree(
  sourceCheckout: string,
  probeDir: string,
  probeId: string,
  angleId: string,
  git: GitRunner,
): SandboxWorktreeRef {
  const resolvedSource = resolve(sourceCheckout);
  const layout = probeLayout(probeDir, probeId);
  ensureTreesRoot(layout);

  const path = layout.childPath(angleId);
  const branch = layout.branchName(angleId);

  releaseBranchHolderOrThrow(git, resolvedSource, probeDir, probeId, branch, path);
  removeRegisteredWorktree(git, resolvedSource, path);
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

  removeRegisteredWorktree(git, resolvedSource, path);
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
