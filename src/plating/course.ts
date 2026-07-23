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

export function courseResultFailed(result: CourseResult): boolean {
  return !result.pass || result.exitCode !== 0;
}

export function effectiveCourseExitCode(result: CourseResult): number {
  if (courseResultFailed(result)) {
    return result.exitCode !== 0 ? result.exitCode : 1;
  }
  return result.exitCode;
}

export function courseResultToTestResult(result: CourseResult): TestResult {
  return {
    exitCode: effectiveCourseExitCode(result),
    stdout: result.stdout,
    stderr: result.stderr,
    combined: result.evidence,
  };
}

export function testResultToCourseResult(result: TestResult): CourseResult {
  return {
    pass: result.exitCode === 0,
    exitCode: result.exitCode,
    evidence: result.combined,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}
