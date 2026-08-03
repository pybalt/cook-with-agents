import type { TestResult } from "../types/types.js";
import { type Course, type CourseContext, type CourseResult } from "./course.js";
export type CommandRunner = (command: string, ctx: CourseContext) => TestResult | Promise<TestResult>;
export declare function runArgvCommand(cwd: string, testCommand: string): TestResult;
export declare class CommandCourse implements Course {
    private readonly runCommand?;
    readonly kind = "command";
    readonly label: string;
    constructor(command: string, runCommand?: CommandRunner | undefined);
    private readonly command;
    execute(ctx: CourseContext): Promise<CourseResult>;
}
