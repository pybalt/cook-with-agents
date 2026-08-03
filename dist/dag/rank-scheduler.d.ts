import type { PlanStep } from "./types.js";
export declare function isStepCompleted(step: PlanStep, completedIds: ReadonlySet<string> | readonly string[]): boolean;
export declare function listReadySteps(steps: readonly PlanStep[], completedIds: ReadonlySet<string> | readonly string[]): PlanStep[];
export declare function selectReadyRank(steps: readonly PlanStep[], completedIds: ReadonlySet<string> | readonly string[], maxParallelSteps: number): PlanStep[];
export declare function selectNextRankWave(steps: readonly PlanStep[], completedIds: ReadonlySet<string> | readonly string[], maxParallelSteps: number): PlanStep[];
