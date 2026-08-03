import { type GitRunner } from "./worktrees/index.js";
import type { SessionState } from "../types/types.js";
export interface IntegrateSuccess {
    status: "success";
}
export interface IntegrateConflict {
    status: "conflict";
    conflictPaths: string[];
}
export interface IntegrateError {
    status: "error";
    message: string;
    dirtyPaths?: string[];
}
export type IntegrateResult = IntegrateSuccess | IntegrateConflict | IntegrateError;
export declare function integrateParentIntoSourceCheckout(session: SessionState, git?: GitRunner): IntegrateResult;
export declare function formatIntegrateConflictMessage(result: IntegrateConflict): string;
