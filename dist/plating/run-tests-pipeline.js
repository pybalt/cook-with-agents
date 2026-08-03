import { buildCommandCourses, buildCoursesFromConfig } from "./course-registry.js";
import { runCoursePipeline, } from "./course-pipeline.js";
export { PIPELINE_COMBINED_LIMIT, buildPipelineCombined, formatCourseHeader, formatPlatingFailureLog, formatPlatingStartLog, parseFailedCourseFromCombined, summarizeCourseName, truncatePipelineCombined, } from "./course-pipeline.js";
export function aggregatePipelineTestResult(commands, runOnce, options = {}) {
    const courses = buildCommandCourses(commands, (cmd) => runOnce(cmd));
    return runCoursePipeline(courses, { cwd: process.cwd() }, options);
}
export function runTestPipeline(config, deps, options = {}) {
    const courses = buildCoursesFromConfig(config, deps);
    return runCoursePipeline(courses, { cwd: config.cwd }, options);
}
//# sourceMappingURL=run-tests-pipeline.js.map