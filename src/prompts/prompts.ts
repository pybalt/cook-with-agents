import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parsePlanDag, type PlanStep } from "../dag/index.js";
import { readPlanMarkdown } from "../kitchen/state.js";
import { platingCourseLabels } from "../plating/plating-labels.js";
import { parseFailedCourseFromCombined } from "../plating/run-tests-pipeline.js";
import type { GrillConfig, SessionState, TestResult } from "../types/types.js";

const promptsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "prompts");

function load(name: string): string {
  return readFileSync(join(promptsDir, name), "utf8");
}

export const chefPlanPrompt = load("chef-plan.txt");
export const chefReviewPrompt = load("chef-review.txt");
export const chefMergeAuditChildPrompt = load("chef-merge-audit-child.txt");
export const chefMergeAuditParentPrompt = load("chef-merge-audit-parent.txt");
export const cookImplementPrompt = load("cook-implement.txt");
export const cookFixPrompt = load("cook-fix.txt");
export const cookMergeAuditFixPrompt = load("cook-merge-audit-fix.txt");
export const tasterCoursePrompt = load("taster-course.txt");

export function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => vars[key] ?? "");
}

export function buildTasterCoursePrompt(brief: string, cwd: string): string {
  return fill(tasterCoursePrompt, { brief, cwd });
}

export function formatTestCommandsList(commands: string[]): string {
  return commands.map((command, index) => `${index + 1}. ${command}`).join("\n");
}

export function buildPlatingPipelineVars(config: GrillConfig): Record<string, string> {
  const labels = platingCourseLabels(config);
  return {
    platingCourseCount: String(labels.length),
    testCommandsList: formatTestCommandsList(labels),
  };
}

export function formatPlanStepAssignment(step: PlanStep): string {
  const parts = [`Step ${step.index}: ${step.title}`, `(id: ${step.id})`];
  if (step.dependsOn.length > 0) {
    parts.push(`depends_on: [${step.dependsOn.join(", ")}]`);
  }
  return parts.join(" ");
}

export function buildImplementPromptForStep(
  config: GrillConfig,
  session: SessionState,
  stepId: string,
  promptVars: Record<string, string>,
): string {
  const planMarkdown = readPlanMarkdown(config, session);
  const step = parsePlanDag(planMarkdown).find((candidate) => candidate.id === stepId);
  const assignedStepLine = step ? formatPlanStepAssignment(step) : stepId;
  return fill(cookImplementPrompt, {
    ...promptVars,
    ...buildPlatingPipelineVars(config),
    assignedStepLine,
  });
}

export function buildPlatingReviewVars(
  config: GrillConfig,
  testResult: TestResult,
): Record<string, string> {
  const total = platingCourseLabels(config).length;
  const failed =
    testResult.exitCode !== 0 ? parseFailedCourseFromCombined(testResult.combined) : null;

  let platingFailure = "";
  if (failed) {
    platingFailure = `Plating failed on course ${failed.index}/${failed.total}: ${failed.command}`;
  } else if (testResult.exitCode !== 0) {
    platingFailure = `Plating pipeline exited with code ${testResult.exitCode}.`;
  }

  return {
    ...buildPlatingPipelineVars(config),
    platingFailure,
    failedCourseIndex: failed ? String(failed.index) : "",
    failedCourseTotal: failed ? String(failed.total) : String(total),
    failedCourseCommand: failed?.command ?? "",
  };
}
