import { type PlanStep } from "../dag/index.js";
import type { GrillConfig, SessionState, TestResult } from "../types/types.js";
export declare const chefPlanPrompt: string;
export declare const chefReviewPrompt: string;
export declare const chefMergeAuditChildPrompt: string;
export declare const chefMergeAuditParentPrompt: string;
export declare const cookImplementPrompt: string;
export declare const cookFixPrompt: string;
export declare const cookMergeAuditFixPrompt: string;
export declare const tasterCoursePrompt: string;
export declare const chefAnglesPrompt: string;
export declare const foragerCodebasePrompt: string;
export declare const foragerWebPrompt: string;
export declare const foragerBurnerPrompt: string;
export declare const chefBurnerReviewPrompt: string;
export declare const chefSynthesizePrompt: string;
export declare function fill(template: string, vars: Record<string, string>): string;
export declare function buildTasterCoursePrompt(brief: string, cwd: string): string;
export declare function formatTestCommandsList(commands: string[]): string;
export declare function buildPlatingPipelineVars(config: GrillConfig): Record<string, string>;
export declare function buildCurrentStepRepairDirective(reason: string, waveStepIds: readonly string[]): string;
export declare function formatPlanStepAssignment(step: PlanStep): string;
export declare function buildImplementPromptForStep(config: GrillConfig, session: SessionState, stepId: string, promptVars: Record<string, string>): string;
export declare function buildReviewFixPromptVars(config: GrillConfig, session: SessionState): Record<string, string>;
export declare function buildPlatingReviewVars(config: GrillConfig, testResult: TestResult): Record<string, string>;
export interface AnglesPromptParams {
    anglesPath: string;
    briefPath: string;
    sourceCheckout: string;
    focalTest: string;
    regressionTests: string;
    maxForagers: number;
    maxBurners: number;
    maxBurnerIterations: number;
}
export declare function buildAnglesPrompt(params: AnglesPromptParams): string;
export interface ForagerCodebasePromptParams {
    cwd: string;
    angleId: string;
    angleBrief: string;
    angleRefs: string;
    findingPath: string;
}
export declare function buildForagerCodebasePrompt(params: ForagerCodebasePromptParams): string;
export interface ForagerWebPromptParams {
    cwd: string;
    angleId: string;
    angleBrief: string;
    angleQueries: string;
    findingPath: string;
}
export declare function buildForagerWebPrompt(params: ForagerWebPromptParams): string;
export interface ForagerBurnerPromptParams {
    sandboxPath: string;
    sandboxBranch: string;
    angleId: string;
    hypothesis: string;
    focalTest: string;
    regressionTests: string;
    maxIterations: number;
    baselineExitCode: number;
    baselineSummary: string;
    findingPath: string;
}
export declare function buildForagerBurnerPrompt(params: ForagerBurnerPromptParams): string;
export interface BurnerReviewPromptParams {
    angleId: string;
    hypothesis: string;
    findingPath: string;
    patchPath: string;
    proposedVerdict: string;
    iterations: number;
    focalTest: string;
    baselineExitCode: number;
    experimentExitCode: number;
    regressionSummary: string;
}
export declare function buildBurnerReviewPrompt(params: BurnerReviewPromptParams): string;
export interface SynthesizePromptParams {
    findingsPath: string;
    briefPath: string;
    anglesPath: string;
    findingsDir: string;
    patchesDir: string;
    burnerVerdicts: string;
    blockedAngles: string;
    probeId: string;
}
export declare function buildSynthesizePrompt(params: SynthesizePromptParams): string;
