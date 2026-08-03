import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { dishLayout } from "./layout.js";
export { assertSafeStepId } from "./layout.js";
const PARENT_DIR = "parent";
export function assertPathInsideDishSession(dishSessionDir, targetPath) {
    dishLayout(dishSessionDir, "").assertPathInsideSession(targetPath);
}
export function dishTreesRoot(dishSessionDir) {
    return dishLayout(dishSessionDir, "").treesRoot;
}
export function parentWorktreePath(dishSessionDir) {
    const layout = dishLayout(dishSessionDir, "");
    const path = resolve(layout.treesRoot, PARENT_DIR);
    layout.assertPathInsideSession(path);
    return path;
}
export function childWorktreePath(dishSessionDir, stepId) {
    return dishLayout(dishSessionDir, "").childPath(stepId);
}
export function parentBranchName(sessionId) {
    return `dish/${sessionId}/parent`;
}
export function childBranchName(sessionId, stepId) {
    return dishLayout(resolve("."), sessionId).branchName(stepId);
}
export function ensureTreesRootDir(dishSessionDir) {
    const treesRoot = dishTreesRoot(dishSessionDir);
    mkdirSync(treesRoot, { recursive: true });
    assertPathInsideDishSession(dishSessionDir, treesRoot);
    return treesRoot;
}
export function isPathInsideDishSession(dishSessionDir, targetPath) {
    try {
        assertPathInsideDishSession(dishSessionDir, targetPath);
        return true;
    }
    catch {
        return false;
    }
}
export function worktreePathHoldingBranch(gitListOutput, branch) {
    const wanted = `refs/heads/${branch}`;
    let currentPath = null;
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
export function isRegisteredWorktreePath(gitListOutput, targetPath) {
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
export function worktreeHasGitMarker(path) {
    return existsSync(join(path, ".git"));
}
//# sourceMappingURL=paths.js.map