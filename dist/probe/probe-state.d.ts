import type { ProbePhase, ProbeSessionState } from "../types/probe.js";
import type { GrillConfig } from "../types/types.js";
export declare function probesRoot(config: GrillConfig): string;
export declare function probeDir(config: GrillConfig, probeId: string): string;
export declare function probePathFor(config: GrillConfig, probeId: string, name: string): string;
export declare function probeHarnessRelativePath(config: GrillConfig, probeId: string, name: string): string;
export declare function clearCurrentProbeId(config: GrillConfig): void;
export declare function readCurrentProbeId(config: GrillConfig): string | null;
export declare function writeCurrentProbeId(config: GrillConfig, probeId: string): void;
export interface ProbeEntry {
    id: string;
    path: string;
    mtimeMs: number;
}
export interface ProbeSummary {
    id: string;
    mtimeMs: number;
    phase?: ProbePhase;
    brief?: string;
    isCurrent: boolean;
}
export declare function listProbes(config: GrillConfig): ProbeEntry[];
export declare function listProbeSummaries(config: GrillConfig): ProbeSummary[];
export declare function pruneProbes(config: GrillConfig, protectId?: string | null): string[];
export declare function loadProbeById(config: GrillConfig, probeId: string): ProbeSessionState | null;
export declare function resolveProbeId(config: GrillConfig, probeId?: string): string | null;
export declare function loadProbe(config: GrillConfig): ProbeSessionState | null;
export declare function saveProbe(config: GrillConfig, probe: ProbeSessionState): void;
export declare function initProbe(config: GrillConfig, brief: string): ProbeSessionState;
export declare function logProbe(config: GrillConfig, probe: ProbeSessionState, message: string): void;
