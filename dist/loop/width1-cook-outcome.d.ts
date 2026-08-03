import type { GrillConfig, SessionState } from "../types/types.js";
import type { ParallelCookOutcome } from "./rank-parallel.js";
export type Width1CookHandle = "continue" | "stop" | "fix-on-child";
export declare function handleWidth1CookOutcome(config: GrillConfig, session: SessionState, outcome: ParallelCookOutcome, phase: "implement" | "fix"): Width1CookHandle;
export declare function escalateMergeAuditFixAttempts(config: GrillConfig, session: SessionState, stepId: string): void;
