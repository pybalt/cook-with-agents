export interface WorktreeContext {
    sourceCheckout: string;
    dishSessionDir: string;
    sessionId: string;
}
export interface ParentWorktreeRef {
    path: string;
    branch: string;
}
export interface ChildWorktreeRef {
    stepId: string;
    path: string;
    branch: string;
}
export interface RollbackRankChildrenResult {
    removedStepIds: string[];
    failedStepIds: string[];
}
export declare class WorktreeInvalidStepIdError extends Error {
    readonly stepId: string;
    readonly name = "WorktreeInvalidStepIdError";
    constructor(stepId: string);
}
export declare class WorktreePathEscapeError extends Error {
    readonly targetPath: string;
    readonly name = "WorktreePathEscapeError";
    constructor(targetPath: string);
}
export declare class WorktreeGitCommandError extends Error {
    readonly command: string;
    readonly exitCode: number;
    readonly stderr: string;
    readonly name = "WorktreeGitCommandError";
    constructor(command: string, exitCode: number, stderr: string);
}
export declare class WorktreeMergeConflictError extends Error {
    readonly stepId: string;
    readonly parentPath: string;
    readonly childBranch: string;
    readonly name = "WorktreeMergeConflictError";
    constructor(stepId: string, parentPath: string, childBranch: string);
}
export declare class WorktreeMergeRecoveryError extends Error {
    readonly parentPath: string;
    readonly detail: string;
    readonly name = "WorktreeMergeRecoveryError";
    constructor(parentPath: string, detail: string);
}
export declare class WorktreeRebaseConflictError extends Error {
    readonly stepId: string;
    readonly childPath: string;
    readonly parentBranch: string;
    readonly name = "WorktreeRebaseConflictError";
    constructor(stepId: string, childPath: string, parentBranch: string);
}
export declare class WorktreeBranchHeldError extends Error {
    readonly branch: string;
    readonly holderPath: string;
    readonly sourceCheckout: string;
    readonly name = "WorktreeBranchHeldError";
    constructor(branch: string, holderPath: string, sourceCheckout: string);
}
export declare class WorktreeGitTimeoutError extends Error {
    readonly command: string;
    readonly timeoutMs: number;
    readonly name = "WorktreeGitTimeoutError";
    constructor(command: string, timeoutMs: number);
}
