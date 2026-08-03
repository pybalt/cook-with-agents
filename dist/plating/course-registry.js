import { CommandCourse } from "./command-course.js";
import { TasterCourse } from "./taster-course.js";
export { platingCourseLabels } from "./plating-labels.js";
export function buildCommandCourses(testCommands, runCommand) {
    return testCommands.map((command) => new CommandCourse(command, runCommand));
}
export function buildCourseFromSpec(spec, deps) {
    if (spec.kind === "command") {
        return new CommandCourse(spec.command, deps.runCommand);
    }
    if (!deps.runTaster) {
        throw new Error("taster course requires a taster runner");
    }
    return new TasterCourse(spec.brief, spec.label, deps.runTaster);
}
export function buildCoursesFromConfig(config, deps = {}) {
    return config.platingCourses.map((spec) => buildCourseFromSpec(spec, deps));
}
//# sourceMappingURL=course-registry.js.map