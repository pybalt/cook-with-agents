import type { ProviderCapabilities } from "../agents/provider.js";
import { formatDishesList, formatStatusSummary, toDishListRows } from "./sessions-cli.js";
import type { ProbePhase, ProbeSessionState } from "../types/probe.js";
import type { GrillConfig, GrillRunOptions } from "../types/types.js";
import type { ProbeSummary } from "../probe/probe-state.js";
type StatusCliConfig = GrillConfig & Pick<GrillRunOptions, "statusKind">;
export interface ProbeListRow {
    id: string;
    mtimeMs: number;
    phase?: ProbePhase;
    brief?: string;
    isCurrent: boolean;
}
export interface ProbeStatusSummary {
    probeId: string;
    phase: ProbePhase;
    anglesPlanned: number;
    anglesCompleted: number;
    anglesBlocked: number;
    findingsPath?: string;
    briefPath: string;
    sessionPath: string;
}
export declare function investigateWebSearchError(providerId: string, capabilities: ProviderCapabilities): string | null;
export declare function toProbeListRows(summaries: ProbeSummary[]): ProbeListRow[];
export declare function formatProbesList(rows: ProbeListRow[]): string;
export declare function buildProbeStatusSummary(config: GrillConfig, probe: ProbeSessionState): ProbeStatusSummary;
export declare function formatProbeStatusSummary(summary: ProbeStatusSummary): string;
export declare function resolveStatusKind(config: StatusCliConfig): "dish" | "probe";
export declare function printProbes(config: GrillConfig): void;
export declare function printProbeStatus(config: GrillConfig): number;
export declare function printResolvedStatus(config: StatusCliConfig): number;
export { formatDishesList, formatStatusSummary, toDishListRows, };
