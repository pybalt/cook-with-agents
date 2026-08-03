import type { TestResult } from "../types/types.js";
export interface CourseContext {
    cwd: string;
}
export interface CourseResult {
    pass: boolean;
    exitCode: number;
    evidence: string;
    stdout: string;
    stderr: string;
}
export interface Course {
    readonly kind: string;
    readonly label: string;
    execute(ctx: CourseContext): Promise<CourseResult>;
}
export declare function courseResultFailed(result: CourseResult): boolean;
export declare function effectiveCourseExitCode(result: CourseResult): number;
export declare function courseResultToTestResult(result: CourseResult): TestResult;
export declare function testResultToCourseResult(result: TestResult): CourseResult;
