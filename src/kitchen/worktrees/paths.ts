import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { assertSafeStepId, dishLayout } from "./layout.js";

export { assertSafeStepId } from "./layout.js";

const PARENT_DIR = "parent";

export function assertPathInsideDishSession(dishSessionDir: string, targetPath: string): void {
  dishLayout(dishSessionDir, "").assertPathInsideSession(targetPath);
}

export function dishTreesRoot(dishSessionDir: string): string {
  return dishLayout(dishSessionDir, "").treesRoot;
}

export function parentWorktreePath(dishSessionDir: string): string {
  const layout = dishLayout(dishSessionDir, "");
  const path = resolve(layout.treesRoot, PARENT_DIR);
  layout.assertPathInsideSession(path);
  return path;
}

export function childWorktreePath(dishSessionDir: string, stepId: string): string {
  return dishLayout(dishSessionDir, "").childPath(stepId);
}

export function parentBranchName(sessionId: string): string {
  return `dish/${sessionId}/parent`;
}

export function childBranchName(sessionId: string, stepId: string): string {
  return dishLayout(resolve("."), sessionId).branchName(stepId);
}

export function ensureTreesRootDir(dishSessionDir: string): string {
  const treesRoot = dishTreesRoot(dishSessionDir);
  mkdirSync(treesRoot, { recursive: true });
  assertPathInsideDishSession(dishSessionDir, treesRoot);
  return treesRoot;
}

export function isPathInsideDishSession(dishSessionDir: string, targetPath: string): boolean {
  try {
    assertPathInsideDishSession(dishSessionDir, targetPath);
    return true;
  } catch {
    return false;
  }
}

export function normalizeForCompare(path: string): string {
  let resolved = resolve(path).replace(/\\/g, "/");
  if (process.platform === "win32") {
    if (resolved.startsWith("//?/")) {
      resolved = resolved.slice(4);
    }
    resolved = resolved.toLowerCase();
  }
  return resolved;
}

export function worktreePathHoldingBranch(
  gitListOutput: string,
  branch: string,
): string | null {
  const wanted = `refs/heads/${branch}`;
  let currentPath: string | null = null;
  for (const line of gitListOutput.split(/\r?\n/)) {
    if (line.startsWith("worktree ")) {
      currentPath = line.slice("worktree ".length).trim();
      continue;
    }
    if (line.startsWith("branch ") && currentPath !== null) {
      if (line.slice("branch ".length).trim() === wanted) {
        return resolve(currentPath);
      }
    }
  }
  return null;
}

export function worktreeBranchAtPath(gitListOutput: string, targetPath: string): string | null {
  const normalized = normalizeForCompare(targetPath);
  let currentPath: string | null = null;
  for (const line of gitListOutput.split(/\r?\n/)) {
    if (line.startsWith("worktree ")) {
      currentPath = line.slice("worktree ".length).trim();
      continue;
    }
    if (line.startsWith("branch ") && currentPath !== null) {
      if (normalizeForCompare(currentPath) === normalized) {
        const ref = line.slice("branch ".length).trim();
        return ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
      }
    }
  }
  return null;
}

export function isRegisteredWorktreePath(gitListOutput: string, targetPath: string): boolean {
  const normalized = normalizeForCompare(targetPath);
  for (const line of gitListOutput.split(/\r?\n/)) {
    if (!line.startsWith("worktree ")) {
      continue;
    }
    const listedPath = line.slice("worktree ".length).trim();
    if (normalizeForCompare(listedPath) === normalized) {
      return true;
    }
  }
  return false;
}

export function worktreeHasGitMarker(path: string): boolean {
  return existsSync(join(path, ".git"));
}
