import type { GrillConfig, TestResult } from "../types/types.js";
import { buildCommandCourses, buildCoursesFromConfig } from "./course-registry.js";
import { runCoursePipeline } from "./course-pipeline.js";

export {
  PIPELINE_COMBINED_LIMIT,
  buildPipelineCombined,
  formatCourseHeader,
  formatPlatingFailureLog,
  formatPlatingStartLog,
  parseFailedCourseFromCombined,
  summarizeCourseName,
  truncatePipelineCombined,
  type PipelineCourseResult,
} from "./course-pipeline.js";

export function aggregatePipelineTestResult(
  commands: string[],
  runOnce: (command: string) => TestResult,
): TestResult {
  const courses = buildCommandCourses(commands, (cmd) => runOnce(cmd));
  return runCoursePipeline(courses, { cwd: process.cwd() });
}

export function runTestPipeline(
  config: GrillConfig,
  runOnce: (command: string) => TestResult,
): TestResult {
  const courses = buildCoursesFromConfig(config, (cmd) => runOnce(cmd));
  return runCoursePipeline(courses, { cwd: config.cwd });
}
