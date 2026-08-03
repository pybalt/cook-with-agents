import type { GrillConfig, RecoveryState, SessionState, Verdict } from "../types/types.js";
export declare function assertKitchenDirContained(cwd: string, kitchenDir: string): void;
export declare function isSafeSessionId(sessionId: string): boolean;
export declare function assertSafeSessionId(sessionId: string): void;
export declare function harnessRoot(config: GrillConfig): string;
export declare function dishesRoot(config: GrillConfig): string;
export declare function sessionDir(config: GrillConfig, sessionId: string): string;
export declare function ensureHarnessDir(config: GrillConfig): string;
export declare function readCurrentSessionId(config: GrillConfig): string | null;
export declare function writeCurrentSessionId(config: GrillConfig, sessionId: string): void;
export declare function pathFor(config: GrillConfig, sessionId: string, name: string): string;
export declare function harnessRelativePath(config: GrillConfig, sessionId: string, name: string): string;
export interface SessionEntry {
    id: string;
    path: string;
    mtimeMs: number;
}
export interface SessionSummary {
    id: string;
    mtimeMs: number;
    phase?: SessionState["phase"];
    lastVerdict?: SessionState["lastVerdict"];
    parentWorktreePath?: string;
    serviceSummaryPath?: string;
    currentRankId?: string;
    isCurrent: boolean;
}
export declare function listSessionSummaries(config: GrillConfig): SessionSummary[];
export declare function setCurrentSessionId(config: GrillConfig, sessionId: string): void;
export declare function listSessions(config: GrillConfig): SessionEntry[];
export declare function pruneSessions(config: GrillConfig, protectId?: string | null): string[];
export declare function loadSessionById(config: GrillConfig, sessionId: string): SessionState | null;
export declare function resolveDishId(config: GrillConfig, dishId?: string): string | null;
export declare function loadSession(config: GrillConfig): SessionState | null;
export declare function saveSession(config: GrillConfig, session: SessionState): void;
export declare function initSession(config: GrillConfig, spec: string): SessionState;
export declare function readReviewBody(config: GrillConfig, session: SessionState): string;
export declare function writeReview(config: GrillConfig, session: SessionState, body: string): void;
export declare function parseVerdict(text: string): Verdict | null;
/** Mark the checklist row for `sliceIndex` as [x]. On finalize, clear Current Step to recipe-complete. */
export declare function markPlanSliceComplete(planMarkdown: string, sliceIndex: number, options?: {
    finalize?: boolean;
}): string;
export declare function markPlanSlicesComplete(planMarkdown: string, sliceIndices: readonly number[], options?: {
    finalize?: boolean;
}): string;
export declare function completeCurrentPlanSlice(config: GrillConfig, session: SessionState, options?: {
    finalize?: boolean;
}): void;
export declare function completePlanWaveSteps(config: GrillConfig, session: SessionState, stepIds: readonly string[], options?: {
    finalize?: boolean;
}): number;
export declare function readPlanMarkdown(config: GrillConfig, session: SessionState): string;
export declare function setParentWorktreePath(session: SessionState, path: string): void;
export declare function recordChildWorktreePath(session: SessionState, stepId: string, path: string): void;
export declare function clearChildWorktreePath(session: SessionState, stepId: string): void;
export declare function recordCookedRankStep(session: SessionState, stepId: string): void;
export declare function clearCookedRankStep(session: SessionState, stepId: string): void;
export declare function clearCookedRankSteps(session: SessionState, stepIds?: readonly string[]): void;
export declare function recordReconciledRankStep(session: SessionState, stepId: string): void;
export declare function clearReconciledRankStep(session: SessionState, stepId: string): void;
export declare function clearReconciledRankSteps(session: SessionState, stepIds?: readonly string[]): void;
export declare function promoteReconciledToCooked(session: SessionState, stepId: string): void;
export declare function recordMergedRankStep(session: SessionState, stepId: string): void;
export declare function clearMergedRankStep(session: SessionState, stepId: string): void;
export declare function clearMergedRankSteps(session: SessionState, stepIds?: readonly string[]): void;
export declare function recordParentExecutorAgentId(session: SessionState, agentId: string): void;
export declare function resolveParentExecutorAgentId(session: SessionState, persistExecutorSession: boolean): string | undefined;
export declare function forgetParentExecutorAgentId(session: SessionState): void;
export declare function recordExecutorAgentId(session: SessionState, stepId: string, agentId: string): void;
export declare function resolveExecutorAgentId(session: SessionState, stepId: string, persistExecutorSession: boolean): string | undefined;
export declare function forgetExecutorAgentId(session: SessionState, stepId: string): void;
export declare function setCurrentRankStep(session: SessionState, stepId: string | undefined): void;
export declare function setCurrentRankStepIds(session: SessionState, stepIds: readonly string[] | undefined): void;
export declare function clearCurrentRankWave(session: SessionState): void;
export declare function clearRankTracking(session: SessionState): void;
export declare function appendRecoveryNotes(session: SessionState, note: string): void;
export declare function setSessionRecovery(session: SessionState, recovery: RecoveryState): void;
export declare function clearSessionRecovery(session: SessionState): void;
export { clearPlatingCheckpoint, invalidatePlatingCheckpoint } from "../plating/plating-checkpoint.js";
export declare function appendMergeAuditNotes(session: SessionState, label: string, note: string): void;
export declare function resetMergeAuditNotes(session: SessionState): void;
export declare function selectMergeAuditNotesForStep(session: SessionState, stepId: string | undefined): string | undefined;
export declare function formatLogLine(message: string, iso?: string): string;
export declare function log(config: GrillConfig, session: SessionState | null, message: string): void;
