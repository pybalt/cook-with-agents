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
): Promise<TestResult> {
  const courses = buildCommandCourses(commands, (cmd) => runOnce(cmd));
  return runCoursePipeline(courses, { cwd: process.cwd() });
}

export function runTestPipeline(
  config: GrillConfig,
  deps: import("./course-registry.js").CourseRegistryDeps,
): Promise<TestResult> {
  const courses = buildCoursesFromConfig(config, deps);
  return runCoursePipeline(courses, { cwd: config.cwd });
}
