import type { TasterRunner } from "../agents/provider.js";
import type { GrillConfig, PlatingCourseSpec } from "../types/types.js";
import { CommandCourse, type CommandRunner } from "./command-course.js";
import type { Course } from "./course.js";
import { TasterCourse } from "./taster-course.js";

export { platingCourseLabels } from "./plating-labels.js";

export interface CourseRegistryDeps {
  runCommand?: CommandRunner;
  runTaster?: TasterRunner;
}

export function buildCommandCourses(
  testCommands: readonly string[],
  runCommand?: CommandRunner,
): Course[] {
  return testCommands.map((command) => new CommandCourse(command, runCommand));
}

export function buildCourseFromSpec(
  spec: PlatingCourseSpec,
  deps: CourseRegistryDeps,
): Course {
  if (spec.kind === "command") {
    return new CommandCourse(spec.command, deps.runCommand);
  }
  if (!deps.runTaster) {
    throw new Error("taster course requires a taster runner");
  }
  return new TasterCourse(spec.brief, spec.label, deps.runTaster);
}

export function buildCoursesFromConfig(
  config: GrillConfig,
  deps: CourseRegistryDeps = {},
): Course[] {
  return config.platingCourses.map((spec) => buildCourseFromSpec(spec, deps));
}
