import type { TasterRunner } from "../agents/provider.js";
import type { GrillConfig, PlatingCourseSpec } from "../types/types.js";
import { type CommandRunner } from "./command-course.js";
import type { Course } from "./course.js";
export { platingCourseLabels } from "./plating-labels.js";
export interface CourseRegistryDeps {
    runCommand?: CommandRunner;
    runTaster?: TasterRunner;
}
export declare function buildCommandCourses(testCommands: readonly string[], runCommand?: CommandRunner): Course[];
export declare function buildCourseFromSpec(spec: PlatingCourseSpec, deps: CourseRegistryDeps): Course;
export declare function buildCoursesFromConfig(config: GrillConfig, deps?: CourseRegistryDeps): Course[];
