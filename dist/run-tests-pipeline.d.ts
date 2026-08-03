import type { GrillConfig, TestResult } from "./types/types.js";
/** Max chars of aggregated plating output passed to chef review (failure section + tail kept). */
export declare const PIPELINE_COMBINED_LIMIT = 50000;
export interface PipelineCourseResult {
    command: string;
    result: TestResult;
}
export declare function formatCourseHeader(index: number, total: number, command: string, exitCode: number): string;
export declare function summarizeCourseName(command: string): string;
export declare function formatPlatingStartLog(commands: string[]): string;
export declare function formatPlatingFailureLog(index: number, total: number, command: string): string;
export declare function parseFailedCourseFromCombined(combined: string): {
    index: number;
    total: number;
    command: string;
} | null;
export declare function buildPipelineCombined(courses: PipelineCourseResult[], options: {
    stoppedEarly: boolean;
    totalCommands: number;
}): string;
export declare function truncatePipelineCombined(combined: string, failureCourseIndex: number): string;
export declare function aggregatePipelineTestResult(commands: string[], runOnce: (command: string) => TestResult): TestResult;
export declare function runTestPipeline(config: GrillConfig, runOnce: (command: string) => TestResult): TestResult;
