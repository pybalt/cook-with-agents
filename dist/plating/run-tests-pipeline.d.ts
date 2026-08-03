import type { GrillConfig, TestResult } from "../types/types.js";
import { type CoursePipelineOptions } from "./course-pipeline.js";
export { PIPELINE_COMBINED_LIMIT, buildPipelineCombined, formatCourseHeader, formatPlatingFailureLog, formatPlatingStartLog, parseFailedCourseFromCombined, summarizeCourseName, truncatePipelineCombined, type CompletedCourseSnapshot, type CoursePipelineOptions, type PipelineCourseResult, } from "./course-pipeline.js";
export interface RunTestPipelineOptions extends CoursePipelineOptions {
}
export declare function aggregatePipelineTestResult(commands: string[], runOnce: (command: string) => TestResult, options?: RunTestPipelineOptions): Promise<TestResult>;
export declare function runTestPipeline(config: GrillConfig, deps: import("./course-registry.js").CourseRegistryDeps, options?: RunTestPipelineOptions): Promise<TestResult>;
