import type { GrillConfig, SessionState } from "../types/types.js";
export declare function failDishOnProviderFatal(config: GrillConfig, session: SessionState, phaseLabel: string, err: unknown): void;
export declare function failDishOnUnrecoverableRankError(config: GrillConfig, session: SessionState, phaseLabel: string, err: unknown): boolean;
