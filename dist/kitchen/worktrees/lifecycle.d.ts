import { type GitRunner } from "./git-runner.js";
import type { ChildWorktreeRef, ParentWorktreeRef, RollbackRankChildrenResult, WorktreeContext } from "./types.js";
export declare function ensureParentWorktree(ctx: WorktreeContext, git?: GitRunner): ParentWorktreeRef;
export declare function childNeedsRebaseOntoParent(git: GitRunner, parentPath: string, parentBranch: string, childBranch: string): boolean;
export declare function rebaseChildOntoParentIfStale(ctx: WorktreeContext, stepId: string, git?: GitRunner): "already-current" | "rebased";
export declare function ensureChildWorktree(ctx: WorktreeContext, stepId: string, git?: GitRunner): ChildWorktreeRef;
export declare function mergeChildIntoParent(ctx: WorktreeContext, stepId: string, git?: GitRunner): void;
export declare function removeChildWorktree(ctx: WorktreeContext, stepId: string, git?: GitRunner): void;
export declare function rollbackRankChildren(ctx: WorktreeContext, stepIds: readonly string[], git?: GitRunner): RollbackRankChildrenResult;
