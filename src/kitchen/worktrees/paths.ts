import { existsSync, mkdirSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { WorktreeInvalidStepIdError, WorktreePathEscapeError } from "./types.js";

const SAFE_STEP_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

const TREES_DIR = "trees";
const PARENT_DIR = "parent";
const CHILD_DIR_PREFIX = "step-";

function pathEscapesRoot(root: string, target: string, allowEqual: boolean): boolean {
  const rel = relative(resolve(root), resolve(target));
  if (!allowEqual && rel === "") return true;
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

export function assertSafeStepId(stepId: string): void {
  if (!stepId || !SAFE_STEP_ID_PATTERN.test(stepId)) {
    throw new WorktreeInvalidStepIdError(stepId);
  }
}

export function assertPathInsideDishSession(dishSessionDir: string, targetPath: string): void {
  const root = resolve(dishSessionDir);
  const target = resolve(targetPath);
  if (pathEscapesRoot(root, target, true)) {
    throw new WorktreePathEscapeError(targetPath);
  }
}

export function dishTreesRoot(dishSessionDir: string): string {
  const root = resolve(dishSessionDir, TREES_DIR);
  assertPathInsideDishSession(dishSessionDir, root);
  return root;
}

export function parentWorktreePath(dishSessionDir: string): string {
  const path = resolve(dishTreesRoot(dishSessionDir), PARENT_DIR);
  assertPathInsideDishSession(dishSessionDir, path);
  return path;
}

export function childWorktreePath(dishSessionDir: string, stepId: string): string {
  assertSafeStepId(stepId);
  const path = resolve(dishTreesRoot(dishSessionDir), `${CHILD_DIR_PREFIX}${stepId}`);
  assertPathInsideDishSession(dishSessionDir, path);
  return path;
}

export function parentBranchName(sessionId: string): string {
  return `dish/${sessionId}/parent`;
}

export function childBranchName(sessionId: string, stepId: string): string {
  assertSafeStepId(stepId);
  return `dish/${sessionId}/${CHILD_DIR_PREFIX}${stepId}`;
}

export function ensureTreesRootDir(dishSessionDir: string): string {
  const treesRoot = dishTreesRoot(dishSessionDir);
  mkdirSync(treesRoot, { recursive: true });
  assertPathInsideDishSession(dishSessionDir, treesRoot);
  return treesRoot;
}

export function isRegisteredWorktreePath(gitListOutput: string, targetPath: string): boolean {
  const normalized = resolve(targetPath);
  for (const line of gitListOutput.split(/\r?\n/)) {
    if (!line.startsWith("worktree ")) {
      continue;
    }
    const listedPath = line.slice("worktree ".length).trim();
    if (resolve(listedPath) === normalized) {
      return true;
    }
  }
  return false;
}

export function worktreeHasGitMarker(path: string): boolean {
  return existsSync(join(path, ".git"));
}
