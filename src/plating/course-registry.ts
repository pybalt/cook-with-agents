import type { GrillConfig } from "../types/types.js";
import { CommandCourse, type CommandRunner } from "./command-course.js";
import type { Course } from "./course.js";

export function buildCommandCourses(
  testCommands: readonly string[],
  runCommand?: CommandRunner,
): Course[] {
  return testCommands.map((command) => new CommandCourse(command, runCommand));
}

export function buildCoursesFromConfig(
  config: GrillConfig,
  runCommand?: CommandRunner,
): Course[] {
  return buildCommandCourses(config.testCommands, runCommand);
}
