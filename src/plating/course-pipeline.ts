import type { TestResult } from "../types/types.js";
import { courseResultToTestResult, courseResultFailed, effectiveCourseExitCode, type Course, type CourseContext } from "./course.js";

export const PIPELINE_COMBINED_LIMIT = 50_000;

const PIPELINE_COMBINED_TAIL = 8_000;

export interface PipelineCourseResult {
  command: string;
  result: TestResult;
}

export interface CompletedCourseSnapshot {
  index: number;
  courseId: string;
  exitCode: number;
  output: string;
}

export interface CoursePipelineOptions {
  startIndex?: number;
  completedSnapshot?: readonly CompletedCourseSnapshot[];
  onCourseCompleted?: (entry: CompletedCourseSnapshot) => void | Promise<void>;
}

export function formatCourseHeader(
  index: number,
  total: number,
  command: string,
  exitCode: number,
): string {
  return `=== [${index}/${total}] ${command} (exit ${exitCode}) ===`;
}

export function summarizeCourseName(command: string): string {
  const parts = command.trim().split(/\s+/);
  if (parts[0] === "npm" && parts[1] === "run" && parts[2]) {
    return parts[2];
  }
  if (parts[0] === "npm" && parts[1]) {
    return parts[1];
  }
  return parts[0] ?? command;
}

export function formatPlatingStartLog(commands: string[]): string {
  const summaries = commands.map(summarizeCourseName).join(", ");
  return `plating for service — ${commands.length} courses: ${summaries}`;
}

export function formatPlatingFailureLog(
  index: number,
  total: number,
  command: string,
): string {
  return `plating failed on course ${index}/${total}: ${command}`;
}

export function parseFailedCourseFromCombined(
  combined: string,
): { index: number; total: number; command: string } | null {
  const matches = [
    ...combined.matchAll(/=== \[(\d+)\/(\d+)\] (.+?) \(exit (\d+)\) ===/g),
  ];
  for (let i = matches.length - 1; i >= 0; i--) {
    const match = matches[i]!;
    const exitCode = Number(match[4]);
    if (exitCode !== 0) {
      return {
        index: Number(match[1]),
        total: Number(match[2]),
        command: match[3]!,
      };
    }
  }
  return null;
}

export function buildPipelineCombined(
  courses: PipelineCourseResult[],
  options: { stoppedEarly: boolean; totalCommands: number },
): string {
  const total = options.totalCommands;
  const sections: string[] = [];

  for (let i = 0; i < courses.length; i++) {
    const course = courses[i]!;
    sections.push(
      formatCourseHeader(i + 1, total, course.command, course.result.exitCode),
    );
    if (course.result.combined) {
      sections.push(course.result.combined);
    }
  }

  if (options.stoppedEarly) {
    sections.push("(stopped — remaining commands not run)");
  }

  return sections.join("\n");
}

export function truncatePipelineCombined(
  combined: string,
  failureCourseIndex: number,
): string {
  if (combined.length <= PIPELINE_COMBINED_LIMIT) {
    return combined;
  }

  if (failureCourseIndex <= 0) {
    return `${combined.slice(0, PIPELINE_COMBINED_LIMIT)}… (truncated, ${combined.length} chars total)`;
  }

  const marker = `=== [${failureCourseIndex}/`;
  const start = combined.indexOf(marker);
  if (start < 0) {
    const tail = combined.slice(-PIPELINE_COMBINED_LIMIT);
    return `… (truncated, ${combined.length} chars total)\n${tail}`;
  }

  const nextHeader = combined.indexOf("\n=== [", start + 1);
  const failureEnd = nextHeader >= 0 ? nextHeader : combined.length;
  const failureSection = combined.slice(start, failureEnd);
  const tailStart = Math.max(failureEnd, combined.length - PIPELINE_COMBINED_TAIL);
  const tail = combined.slice(tailStart);
  const notice = `… (truncated for chef review; ${PIPELINE_COMBINED_LIMIT} char limit; failure section preserved) …`;

  const headerEndInSection = failureSection.indexOf("\n");
  const failureHeader =
    headerEndInSection >= 0 ? failureSection.slice(0, headerEndInSection) : failureSection;
  const failureBody =
    headerEndInSection >= 0 ? failureSection.slice(headerEndInSection + 1) : "";

  const minParts = [failureHeader, notice].join("\n");
  if (minParts.length >= PIPELINE_COMBINED_LIMIT) {
    return minParts.slice(0, PIPELINE_COMBINED_LIMIT);
  }

  let tailBudget = Math.min(tail.length, PIPELINE_COMBINED_TAIL);
  let bodyBudget =
    PIPELINE_COMBINED_LIMIT - failureHeader.length - notice.length - tailBudget - 3;

  if (bodyBudget < 0) {
    tailBudget = Math.max(
      0,
      PIPELINE_COMBINED_LIMIT - failureHeader.length - notice.length - 3,
    );
    bodyBudget = 0;
  }

  const keptBody = failureBody.slice(0, Math.max(0, bodyBudget));
  const keptTail = tail.slice(-tailBudget);

  const parts: string[] = [failureHeader];
  if (keptBody) {
    parts.push(keptBody);
  }
  parts.push(notice);
  if (keptTail) {
    parts.push(keptTail);
  }

  let truncated = parts.join("\n");
  if (truncated.length > PIPELINE_COMBINED_LIMIT) {
    truncated = truncated.slice(0, PIPELINE_COMBINED_LIMIT);
  }

  return truncated;
}

export function runCoursePipeline(
  courses: readonly Course[],
  ctx: CourseContext,
  options: CoursePipelineOptions = {},
): Promise<TestResult> {
  return runCoursePipelineAsync(courses, ctx, options);
}

function snapshotToPipelineResult(snapshot: CompletedCourseSnapshot): PipelineCourseResult {
  return {
    command: snapshot.courseId,
    result: {
      exitCode: snapshot.exitCode,
      stdout: snapshot.exitCode === 0 ? snapshot.output : "",
      stderr: snapshot.exitCode !== 0 ? snapshot.output : "",
      combined: snapshot.output,
    },
  };
}

async function runCoursePipelineAsync(
  courses: readonly Course[],
  ctx: CourseContext,
  options: CoursePipelineOptions = {},
): Promise<TestResult> {
  if (courses.length === 0) {
    return { exitCode: 0, stdout: "", stderr: "", combined: "" };
  }

  const startIndex = options.startIndex ?? 0;
  const completedSnapshot = options.completedSnapshot ?? [];
  const pipelineCourses: PipelineCourseResult[] = completedSnapshot
    .filter((entry) => entry.index < startIndex)
    .sort((left, right) => left.index - right.index)
    .map(snapshotToPipelineResult);

  let exitCode = 0;
  let stoppedEarly = false;

  for (let i = startIndex; i < courses.length; i++) {
    const course = courses[i]!;
    const courseResult = await course.execute(ctx);
    const testResult = courseResultToTestResult(courseResult);
    if (courseResultFailed(courseResult)) {
      pipelineCourses.push({ command: course.label, result: testResult });
      exitCode = effectiveCourseExitCode(courseResult);
      stoppedEarly = i < courses.length - 1;
      break;
    }
    await options.onCourseCompleted?.({
      index: i,
      courseId: course.label,
      exitCode: testResult.exitCode,
      output: testResult.combined,
    });
    pipelineCourses.push({ command: course.label, result: testResult });
  }

  const failureCourseIndex =
    pipelineCourses.find((course) => course.result.exitCode !== 0) !== undefined
      ? pipelineCourses.findIndex((course) => course.result.exitCode !== 0) + 1
      : 0;

  const combined = truncatePipelineCombined(
    buildPipelineCombined(pipelineCourses, {
      stoppedEarly,
      totalCommands: courses.length,
    }),
    failureCourseIndex,
  );

  const stdout = pipelineCourses.map((course) => course.result.stdout).filter(Boolean).join("\n");
  const stderr = pipelineCourses.map((course) => course.result.stderr).filter(Boolean).join("\n");

  return {
    exitCode,
    stdout,
    stderr,
    combined,
  };
}
