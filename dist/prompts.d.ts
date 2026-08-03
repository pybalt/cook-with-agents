import type { GrillConfig, TestResult } from "./types/types.js";
export declare const chefPlanPrompt: string;
export declare const chefReviewPrompt: string;
export declare const cookImplementPrompt: string;
export declare const cookFixPrompt: string;
export declare function fill(template: string, vars: Record<string, string>): string;
export declare function formatTestCommandsList(commands: string[]): string;
export declare function buildPlatingPipelineVars(config: GrillConfig): Record<string, string>;
export declare function buildPlatingReviewVars(config: GrillConfig, testResult: TestResult): Record<string, string>;
