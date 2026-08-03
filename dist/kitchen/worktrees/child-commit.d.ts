import { type GitRunner } from "./git-runner.js";
export declare function commitWorktreeIfDirty(worktreePath: string, message: string, git?: GitRunner): boolean;
export declare function candidateRecoveryCommitMessage(stepId: string): string;
export declare function commitChildCandidateRecovery(childPath: string, stepId: string, git?: GitRunner): boolean;
export declare function commitChildWorktreeIfDirty(childPath: string, stepId: string, git?: GitRunner): boolean;
