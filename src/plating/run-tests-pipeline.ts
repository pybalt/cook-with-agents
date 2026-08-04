import type { GrillConfig, TestResult } from "../types/types.js";
import { buildCommandCourses, buildCoursesFromConfig } from "./course-registry.js";
import {
  type CompletedCourseSnapshot,
  type CoursePipelineOptions,
  runCoursePipeline,
} from "./course-pipeline.js";

export {
  PIPELINE_COMBINED_LIMIT,
  buildPipelineCombined,
  formatCourseHeader,
  formatPlatingFailureLog,
  formatPlatingStartLog,
  parseFailedCourseFromCombined,
  summarizeCourseName,
  truncatePipelineCombined,
  type CompletedCourseSnapshot,
  type CoursePipelineOptions,
  type PipelineCourseResult,
} from "./course-pipeline.js";

export interface RunTestPipelineOptions extends CoursePipelineOptions {}

export function aggregatePipelineTestResult(
  commands: string[],
  runOnce: (command: string) => TestResult,
  options: RunTestPipelineOptions = {},
): Promise<TestResult> {
  const courses = buildCommandCourses(commands, (cmd) => runOnce(cmd));
  return runCoursePipeline(courses, { cwd: process.cwd() }, options);
}

export function runTestPipeline(
  config: GrillConfig,
  deps: import("./course-registry.js").CourseRegistryDeps,
  options: RunTestPipelineOptions = {},
): Promise<TestResult> {
  const courses = buildCoursesFromConfig(config, deps);
  return runCoursePipeline(courses, { cwd: config.cwd }, options);
}
