import type { TasterRunner } from "../agents/provider.js";
import type { GrillConfig, PlatingCourseSpec } from "../types/types.js";
import { CommandCourse, type CommandRunner } from "./command-course.js";
import type { Course } from "./course.js";
import { TasterCourse } from "./taster-course.js";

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

export function platingCourseLabels(config: GrillConfig): string[] {
  return config.platingCourses.map((spec) => {
    if (spec.kind === "command") {
      return spec.command;
    }
    if (spec.label?.trim()) {
      return spec.label.trim();
    }
    const trimmed = spec.brief.trim();
    if (trimmed.length <= 48) {
      return `taster: ${trimmed}`;
    }
    return `taster: ${trimmed.slice(0, 45)}…`;
  });
}

export function buildCoursesFromConfig(
  config: GrillConfig,
  deps: CourseRegistryDeps = {},
): Course[] {
  return config.platingCourses.map((spec) => buildCourseFromSpec(spec, deps));
}
