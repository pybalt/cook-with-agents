import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { commitWorktreeIfDirty } from "./child-commit.js";
import { runGitBestEffort, runGitOrThrow, type GitRunner } from "./git-runner.js";
import { probeLayout } from "./layout.js";
import {
  isRegisteredWorktreePath,
  worktreeHasGitMarker,
} from "./paths.js";

export interface SandboxWorktreeRef {
  angleId: string;
  path: string;
  branch: string;
}

function listWorktrees(git: GitRunner, sourceCheckout: string): string {
  return runGitOrThrow(git, sourceCheckout, ["worktree", "list", "--porcelain"]).stdout;
}

function pruneWorktrees(git: GitRunner, sourceCheckout: string): void {
  runGitBestEffort(git, sourceCheckout, ["worktree", "prune"]);
}

function removeDirectoryIfPresent(path: string): void {
  if (!existsSync(path)) {
    return;
  }
  rmSync(path, { recursive: true, force: true });
}

function removeRegisteredWorktree(
  git: GitRunner,
  sourceCheckout: string,
  worktreePath: string,
): void {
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

function deleteBranchBestEffort(git: GitRunner, sourceCheckout: string, branch: string): void {
  runGitBestEffort(git, sourceCheckout, ["branch", "-D", branch]);
}

function isWorktreeUsable(
  git: GitRunner,
  sourceCheckout: string,
  worktreePath: string,
): boolean {
  const listed = listWorktrees(git, sourceCheckout);
  return isRegisteredWorktreePath(listed, worktreePath) && worktreeHasGitMarker(worktreePath);
}

function healStaleWorktreeRegistration(
  git: GitRunner,
  sourceCheckout: string,
  worktreePath: string,
): void {
  if (isWorktreeUsable(git, sourceCheckout, worktreePath)) {
    return;
  }
  removeRegisteredWorktree(git, sourceCheckout, worktreePath);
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

  if (isWorktreeUsable(git, resolvedSource, path)) {
    return { angleId, path, branch };
  }

  healStaleWorktreeRegistration(git, resolvedSource, path);

  const branchExists =
    runGitBestEffort(git, resolvedSource, ["show-ref", "--verify", `refs/heads/${branch}`])
      .exitCode === 0;

  if (branchExists) {
    runGitOrThrow(git, resolvedSource, ["worktree", "add", path, branch]);
  } else {
    runGitOrThrow(git, resolvedSource, ["worktree", "add", "-b", branch, path, "HEAD"]);
  }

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
