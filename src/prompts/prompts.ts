import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseFailedCourseFromCombined } from "../plating/run-tests-pipeline.js";
import type { GrillConfig, TestResult } from "../types/types.js";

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

export function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => vars[key] ?? "");
}

export function formatTestCommandsList(commands: string[]): string {
  return commands.map((command, index) => `${index + 1}. ${command}`).join("\n");
}

export function buildPlatingPipelineVars(config: GrillConfig): Record<string, string> {
  return {
    platingCourseCount: String(config.testCommands.length),
    testCommandsList: formatTestCommandsList(config.testCommands),
  };
}

export function buildPlatingReviewVars(
  config: GrillConfig,
  testResult: TestResult,
): Record<string, string> {
  const total = config.testCommands.length;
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
