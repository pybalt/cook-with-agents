import { type GitRunner } from "./worktrees/index.js";
import type { GrillConfig, SessionState } from "../types/types.js";
export interface ServiceSummaryInput {
    dishId: string;
    phase: SessionState["phase"];
    parentWorktreePath?: string;
    parentBranch: string;
    whatChangedLines: string[];
    lastVerdict?: SessionState["lastVerdict"];
    lastTestExitCode?: number;
    recoveryNotes?: string;
    integrateCommand: string;
}
export declare function serviceSummaryRelativePath(dishId: string): string;
export declare function serviceSummaryHarnessPath(config: GrillConfig, dishId: string): string;
export declare function serviceSummaryAbsolutePath(config: GrillConfig, dishId: string): string;
export declare function buildServiceSummaryContent(input: ServiceSummaryInput): string;
export declare function buildServiceSummaryInput(config: GrillConfig, session: SessionState, git?: GitRunner): ServiceSummaryInput;
export declare function writeServiceSummary(config: GrillConfig, session: SessionState): string;
export declare function readServiceSummary(config: GrillConfig, dishId: string): string | null;
export declare function finalizeDishTerminalState(config: GrillConfig, session: SessionState): void;
export declare function ensureServiceSummaryForTerminalDish(config: GrillConfig, session: SessionState): string | null;
export declare function normalizeSourceCheckoutPath(session: SessionState): string | null;
