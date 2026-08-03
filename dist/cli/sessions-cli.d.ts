import type { SessionSummary } from "../kitchen/state.js";
import type { GrillConfig, SessionState } from "../types/types.js";
export interface DishListRow {
    id: string;
    mtimeMs: number;
    phase?: string;
    lastVerdict?: string;
    parentWorktreePath?: string;
    serviceSummaryPath?: string;
    currentRankId?: string;
    isCurrent: boolean;
}
export interface DishStatusSummary {
    dishId: string;
    phase: SessionState["phase"];
    sliceIndex: number;
    lastVerdict?: SessionState["lastVerdict"];
    iteration: number;
    parentWorktreePath?: string;
    serviceSummaryPath?: string;
    currentRankId?: string;
    currentRankStepIds?: string[];
    specPath: string;
    planPath: string;
    reviewPath: string;
    sessionPath: string;
}
export declare function toDishListRows(summaries: SessionSummary[]): DishListRow[];
export declare function formatDishesList(rows: DishListRow[]): string;
export declare function formatStatusSummary(summary: DishStatusSummary): string;
export declare function buildStatusSummary(config: GrillConfig, session: SessionState): DishStatusSummary;
export declare function printDishes(config: GrillConfig): void;
export declare function printStatus(config: GrillConfig): number;
