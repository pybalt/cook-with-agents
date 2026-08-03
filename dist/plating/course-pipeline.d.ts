import type { TestResult } from "../types/types.js";
import { type Course, type CourseContext } from "./course.js";
export declare const PIPELINE_COMBINED_LIMIT = 50000;
export interface PipelineCourseResult {
    command: string;
    result: TestResult;
}
export interface CompletedCourseSnapshot {
    index: number;
    courseId: string;
    exitCode: number;
    output: string;
}
export interface CoursePipelineOptions {
    startIndex?: number;
    completedSnapshot?: readonly CompletedCourseSnapshot[];
    onCourseCompleted?: (entry: CompletedCourseSnapshot) => void | Promise<void>;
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
export declare function runCoursePipeline(courses: readonly Course[], ctx: CourseContext, options?: CoursePipelineOptions): Promise<TestResult>;
