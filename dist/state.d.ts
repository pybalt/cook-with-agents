import type { GrillConfig, SessionState, Verdict } from "./types/types.js";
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
    isCurrent: boolean;
}
export declare function listSessionSummaries(config: GrillConfig): SessionSummary[];
export declare function setCurrentSessionId(config: GrillConfig, sessionId: string): void;
export declare function listSessions(config: GrillConfig): SessionEntry[];
export declare function pruneSessions(config: GrillConfig, protectId?: string | null): string[];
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
export declare function completeCurrentPlanSlice(config: GrillConfig, session: SessionState, options?: {
    finalize?: boolean;
}): void;
export declare function formatLogLine(message: string, iso?: string): string;
export declare function log(config: GrillConfig, session: SessionState | null, message: string): void;
