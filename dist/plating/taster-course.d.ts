import type { TasterRunner } from "../agents/provider.js";
import { type Course, type CourseContext, type CourseResult } from "./course.js";
export declare class TasterCourse implements Course {
    private readonly brief;
    private readonly runTaster;
    readonly kind = "taster";
    readonly label: string;
    constructor(brief: string, label: string | undefined, runTaster: TasterRunner);
    execute(ctx: CourseContext): Promise<CourseResult>;
}
