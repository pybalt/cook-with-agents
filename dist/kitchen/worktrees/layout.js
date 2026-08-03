import { isAbsolute, relative, resolve, sep } from "node:path";
import { WorktreeInvalidStepIdError, WorktreePathEscapeError } from "./types.js";
const SAFE_STEP_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]*$/;
const TREES_DIR = "trees";
const SANDBOXES_DIR = "sandboxes";
const CHILD_DIR_PREFIX = "step-";
const DISH_BRANCH_PREFIX = "dish";
const PROBE_BRANCH_PREFIX = "probe";
function pathEscapesRoot(root, target, allowEqual) {
    const rel = relative(resolve(root), resolve(target));
    if (!allowEqual && rel === "") {
        return true;
    }
    return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}
function assertPathInside(root, targetPath, allowEqual) {
    const target = resolve(targetPath);
    if (pathEscapesRoot(root, target, allowEqual)) {
        throw new WorktreePathEscapeError(targetPath);
    }
}
export function assertSafeStepId(stepId) {
    if (!stepId || !SAFE_STEP_ID_PATTERN.test(stepId)) {
        throw new WorktreeInvalidStepIdError(stepId);
    }
}
function createLayout(sessionDir, sessionId, treesDirName, branchPrefix, childDirPrefix) {
    const resolvedDir = resolve(sessionDir);
    const treesRoot = resolve(resolvedDir, treesDirName);
    assertPathInside(resolvedDir, treesRoot, true);
    return {
        sessionDir: resolvedDir,
        sessionId,
        treesRoot,
        childPath(id) {
            assertSafeStepId(id);
            const childName = childDirPrefix ? `${childDirPrefix}${id}` : id;
            const path = resolve(treesRoot, childName);
            assertPathInside(resolvedDir, path, true);
            return path;
        },
        branchName(id) {
            assertSafeStepId(id);
            const childSegment = childDirPrefix ? `${childDirPrefix}${id}` : id;
            return `${branchPrefix}/${sessionId}/${childSegment}`;
        },
        assertPathInsideSession(targetPath) {
            assertPathInside(resolvedDir, targetPath, true);
        },
    };
}
export function dishLayout(sessionDir, sessionId) {
    return createLayout(sessionDir, sessionId, TREES_DIR, DISH_BRANCH_PREFIX, CHILD_DIR_PREFIX);
}
export function probeLayout(probeDir, probeId) {
    return createLayout(probeDir, probeId, SANDBOXES_DIR, PROBE_BRANCH_PREFIX, "");
}
//# sourceMappingURL=layout.js.map