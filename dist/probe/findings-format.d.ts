import type { BurnerOutcome, ProbeSessionState } from "../types/probe.js";
import type { GrillConfig } from "../types/types.js";
export type ArtifactCaps = {
    maxLines: number;
};
export declare const ARTIFACT_CAPS: {
    readonly angleReport: {
        readonly maxLines: 80;
    };
    readonly findings: {
        readonly maxLines: 120;
    };
};
export type EnforceArtifactCapsResult = {
    body: string;
    strippedFencedBlocks: number;
    truncatedLines: number;
};
export type ArtifactWriteResult = EnforceArtifactCapsResult & {
    path: string;
};
export declare function enforceArtifactCaps(body: string, caps: ArtifactCaps): EnforceArtifactCapsResult;
export declare function formatBurnerVerdictsBlock(outcomes: BurnerOutcome[]): string;
export declare function formatBlockedAnglesBlock(ids: string[]): string;
export declare function writeAngleReport(config: GrillConfig, probe: ProbeSessionState, angleId: string, body: string): ArtifactWriteResult;
export declare function writeFindings(config: GrillConfig, probe: ProbeSessionState, body: string): ArtifactWriteResult;
