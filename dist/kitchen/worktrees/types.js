export class WorktreeInvalidStepIdError extends Error {
    stepId;
    name = "WorktreeInvalidStepIdError";
    constructor(stepId) {
        super(`Invalid worktree step id: "${stepId}"`);
        this.stepId = stepId;
    }
}
export class WorktreePathEscapeError extends Error {
    targetPath;
    name = "WorktreePathEscapeError";
    constructor(targetPath) {
        super(`Worktree path escapes dish session directory: ${targetPath}`);
        this.targetPath = targetPath;
    }
}
export class WorktreeGitCommandError extends Error {
    command;
    exitCode;
    stderr;
    name = "WorktreeGitCommandError";
    constructor(command, exitCode, stderr) {
        super(`Git command failed (${exitCode}): git ${command}\n${stderr.trim()}`);
        this.command = command;
        this.exitCode = exitCode;
        this.stderr = stderr;
    }
}
export class WorktreeMergeConflictError extends Error {
    stepId;
    parentPath;
    childBranch;
    name = "WorktreeMergeConflictError";
    constructor(stepId, parentPath, childBranch) {
        super(`Merge conflict merging step "${stepId}" branch "${childBranch}" into parent worktree "${parentPath}"`);
        this.stepId = stepId;
        this.parentPath = parentPath;
        this.childBranch = childBranch;
    }
}
export class WorktreeMergeRecoveryError extends Error {
    parentPath;
    detail;
    name = "WorktreeMergeRecoveryError";
    constructor(parentPath, detail) {
        super(`Parent worktree "${parentPath}" could not be restored after merge failure: ${detail.trim()}`);
        this.parentPath = parentPath;
        this.detail = detail;
    }
}
export class WorktreeRebaseConflictError extends Error {
    stepId;
    childPath;
    parentBranch;
    name = "WorktreeRebaseConflictError";
    constructor(stepId, childPath, parentBranch) {
        super(`Rebase conflict rebasing step "${stepId}" onto "${parentBranch}" in "${childPath}"`);
        this.stepId = stepId;
        this.childPath = childPath;
        this.parentBranch = parentBranch;
    }
}
export class WorktreeBranchHeldError extends Error {
    branch;
    holderPath;
    sourceCheckout;
    name = "WorktreeBranchHeldError";
    constructor(branch, holderPath, sourceCheckout) {
        super(`Branch "${branch}" is already checked out at "${holderPath}", which is outside this dish's kitchen, so its worktree cannot be created. ` +
            `Free the branch and resume — either \`git -C "${sourceCheckout}" worktree remove "${holderPath}"\` if that worktree is disposable, or switch that checkout to a different branch.`);
        this.branch = branch;
        this.holderPath = holderPath;
        this.sourceCheckout = sourceCheckout;
    }
}
export class WorktreeGitTimeoutError extends Error {
    command;
    timeoutMs;
    name = "WorktreeGitTimeoutError";
    constructor(command, timeoutMs) {
        super(`Git command timed out after ${timeoutMs}ms: git ${command}`);
        this.command = command;
        this.timeoutMs = timeoutMs;
    }
}
//# sourceMappingURL=types.js.map