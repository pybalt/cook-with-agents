import type { PlatingCheckpoint, PlatingCourseSpec, SessionState } from "../types/types.js";
export interface PlatingFingerprintInput {
    courseIds: readonly string[];
    parentHeadSha: string;
    sliceIndex: number;
    currentRankId?: string;
    currentRankStepIds?: readonly string[];
}
export declare function courseIdsFromPlatingSpecs(specs: readonly PlatingCourseSpec[]): string[];
export declare function readParentHeadSha(parentPath: string): string;
export declare function computePlatingFingerprint(input: PlatingFingerprintInput): string;
export declare function isValidPlatingCheckpoint(value: unknown): value is PlatingCheckpoint;
export declare function createPlatingCheckpoint(fingerprint: string): PlatingCheckpoint;
export declare function validatePlatingCheckpointForResume(checkpoint: PlatingCheckpoint | undefined, fingerprint: string): number;
export declare function recordPlatingCourseCompleted(checkpoint: PlatingCheckpoint, index: number, courseId: string, exitCode: number, output: string): PlatingCheckpoint;
export declare function clearPlatingCheckpoint(session: SessionState): void;
export declare function invalidatePlatingCheckpoint(session: SessionState): void;
