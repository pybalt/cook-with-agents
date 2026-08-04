import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { findCurrentStepScope, parsePlanDag, type PlanStep } from "../dag/index.js";
import { parentBranchName } from "../kitchen/worktrees/paths.js";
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
export const chefAnglesPrompt = load("chef-angles.txt");
export const foragerCodebasePrompt = load("forager-codebase.txt");
export const foragerWebPrompt = load("forager-web.txt");
export const foragerBurnerPrompt = load("forager-burner.txt");
export const chefBurnerReviewPrompt = load("chef-burner-review.txt");
export const chefSynthesizePrompt = load("chef-synthesize.txt");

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

export function buildCurrentStepRepairDirective(
  reason: string,
  waveStepIds: readonly string[],
): string {
  if (!reason) {
    return "";
  }
  return [
    "CURRENT STEP REPAIR (mandatory — plan contract drift detected):",
    `Validation failure: ${reason}`,
    `Active scheduler wave step ids: ${waveStepIds.length > 0 ? waveStepIds.join(", ") : "(unknown)"}`,
    "Rewrite only the ## Current Step section. Each wave step must have its own block with a non-empty Files: line and Acceptance criteria: with at least one - bullet.",
    "",
  ].join("\n");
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
    assignedStepScope:
      findCurrentStepScope(planMarkdown, stepId) ??
      `(no "## Current Step" entry for ${stepId} — treat the checklist line above as the full scope)`,
  });
}

export function buildReviewFixPromptVars(
  config: GrillConfig,
  session: SessionState,
): Record<string, string> {
  const waveIds =
    session.currentRankStepIds ??
    (session.currentRankId ? [session.currentRankId] : []);
  return {
    parentWorktreePath: session.parentWorktreePath ?? config.cwd,
    parentBranch: parentBranchName(session.sessionId),
    currentRankStepIds: waveIds.length > 0 ? waveIds.join(", ") : "(none)",
  };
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

export interface AnglesPromptParams {
  anglesPath: string;
  briefPath: string;
  sourceCheckout: string;
  focalTest: string;
  regressionTests: string;
  maxForagers: number;
  maxBurners: number;
  maxBurnerIterations: number;
}

export function buildAnglesPrompt(params: AnglesPromptParams): string {
  return fill(chefAnglesPrompt, {
    anglesPath: params.anglesPath,
    briefPath: params.briefPath,
    sourceCheckout: params.sourceCheckout,
    focalTest: params.focalTest,
    regressionTests: params.regressionTests,
    maxForagers: String(params.maxForagers),
    maxBurners: String(params.maxBurners),
    maxBurnerIterations: String(params.maxBurnerIterations),
  });
}

export interface ForagerCodebasePromptParams {
  cwd: string;
  angleId: string;
  angleBrief: string;
  angleRefs: string;
  findingPath: string;
}

export function buildForagerCodebasePrompt(params: ForagerCodebasePromptParams): string {
  return fill(foragerCodebasePrompt, {
    cwd: params.cwd,
    angleId: params.angleId,
    angleBrief: params.angleBrief,
    angleRefs: params.angleRefs,
    findingPath: params.findingPath,
  });
}

export interface ForagerWebPromptParams {
  cwd: string;
  angleId: string;
  angleBrief: string;
  angleQueries: string;
  findingPath: string;
}

export function buildForagerWebPrompt(params: ForagerWebPromptParams): string {
  return fill(foragerWebPrompt, {
    cwd: params.cwd,
    angleId: params.angleId,
    angleBrief: params.angleBrief,
    angleQueries: params.angleQueries,
    findingPath: params.findingPath,
  });
}

export interface ForagerBurnerPromptParams {
  sandboxPath: string;
  sandboxBranch: string;
  angleId: string;
  hypothesis: string;
  focalTest: string;
  regressionTests: string;
  maxIterations: number;
  baselineExitCode: number;
  baselineSummary: string;
  findingPath: string;
}

export function buildForagerBurnerPrompt(params: ForagerBurnerPromptParams): string {
  return fill(foragerBurnerPrompt, {
    sandboxPath: params.sandboxPath,
    sandboxBranch: params.sandboxBranch,
    angleId: params.angleId,
    hypothesis: params.hypothesis,
    focalTest: params.focalTest,
    regressionTests: params.regressionTests,
    maxIterations: String(params.maxIterations),
    baselineExitCode: String(params.baselineExitCode),
    baselineSummary: params.baselineSummary,
    findingPath: params.findingPath,
  });
}

export interface BurnerReviewPromptParams {
  angleId: string;
  hypothesis: string;
  findingPath: string;
  patchPath: string;
  proposedVerdict: string;
  iterations: number;
  focalTest: string;
  baselineExitCode: number;
  experimentExitCode: number;
  regressionSummary: string;
}

export function buildBurnerReviewPrompt(params: BurnerReviewPromptParams): string {
  return fill(chefBurnerReviewPrompt, {
    angleId: params.angleId,
    hypothesis: params.hypothesis,
    findingPath: params.findingPath,
    patchPath: params.patchPath,
    proposedVerdict: params.proposedVerdict,
    iterations: String(params.iterations),
    focalTest: params.focalTest,
    baselineExitCode: String(params.baselineExitCode),
    experimentExitCode: String(params.experimentExitCode),
    regressionSummary: params.regressionSummary,
  });
}

export interface SynthesizePromptParams {
  findingsPath: string;
  briefPath: string;
  anglesPath: string;
  findingsDir: string;
  patchesDir: string;
  burnerVerdicts: string;
  blockedAngles: string;
  probeId: string;
}

export function buildSynthesizePrompt(params: SynthesizePromptParams): string {
  return fill(chefSynthesizePrompt, {
    findingsPath: params.findingsPath,
    briefPath: params.briefPath,
    anglesPath: params.anglesPath,
    findingsDir: params.findingsDir,
    patchesDir: params.patchesDir,
    burnerVerdicts: params.burnerVerdicts,
    blockedAngles: params.blockedAngles,
    probeId: params.probeId,
  });
}
