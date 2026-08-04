import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parsePlanDag } from "../dag/index.js";
import {
  createProcessGitRunner,
  parentBranchName,
  runGitBestEffort,
  type GitRunner,
} from "./worktrees/index.js";
import type { GrillConfig, SessionState } from "../types/types.js";
import {
  harnessRelativePath,
  log,
  pathFor,
  saveSession,
} from "./state.js";

const SUMMARY_FILENAME = "SUMMARY.md";

export interface ServiceSummaryInput {
  dishId: string;
  phase: SessionState["phase"];
  parentWorktreePath?: string;
  parentBranch: string;
  whatChangedLines: string[];
  lastVerdict?: SessionState["lastVerdict"];
  lastTestExitCode?: number;
  recoveryNotes?: string;
  integrateCommand: string;
}

export function serviceSummaryRelativePath(dishId: string): string {
  return `dishes/${dishId}/${SUMMARY_FILENAME}`;
}

export function serviceSummaryHarnessPath(config: GrillConfig, dishId: string): string {
  return harnessRelativePath(config, dishId, SUMMARY_FILENAME);
}

export function serviceSummaryAbsolutePath(config: GrillConfig, dishId: string): string {
  return pathFor(config, dishId, SUMMARY_FILENAME);
}

function describePlatingOutcome(input: ServiceSummaryInput): string {
  if (input.lastTestExitCode !== undefined) {
    return input.lastTestExitCode === 0
      ? "plating passed"
      : `plating failed (exit ${input.lastTestExitCode})`;
  }
  if (input.lastVerdict) {
    return `last verdict ${input.lastVerdict}`;
  }
  return "no plating outcome recorded";
}

function completedStepsFromMergedRank(session: SessionState): string[] {
  if (session.mergedRankStepIds && session.mergedRankStepIds.length > 0) {
    return session.mergedRankStepIds.map((stepId) => `- ${stepId}`);
  }
  return ["(no completed plan steps recorded)"];
}

function completedStepsFromPlanParseFailure(session: SessionState): string[] {
  return completedStepsFromMergedRank(session);
}

function listCompletedPlanStepLines(config: GrillConfig, session: SessionState): string[] {
  const planPath = pathFor(config, session.sessionId, "PLAN.md");
  if (existsSync(planPath)) {
    try {
      const completed = parsePlanDag(readFileSync(planPath, "utf8")).filter((step) => step.done);
      if (completed.length > 0) {
        return completed.map((step) => `- Step ${step.index}: ${step.title} (id: ${step.id})`);
      }
    } catch {
      return completedStepsFromPlanParseFailure(session);
    }
  }

  return completedStepsFromMergedRank(session);
}

function listParentDiffLines(
  sourceCheckout: string,
  parentBranch: string,
  git: GitRunner,
): string[] {
  const branchExists =
    runGitBestEffort(git, sourceCheckout, [
      "show-ref",
      "--verify",
      `refs/heads/${parentBranch}`,
    ]).exitCode === 0;
  if (!branchExists) {
    return ["(parent branch not found in source checkout)"];
  }

  const diff = runGitBestEffort(git, sourceCheckout, [
    "diff",
    "--name-status",
    `HEAD...${parentBranch}`,
  ]);
  if (diff.exitCode !== 0) {
    return ["(could not diff parent branch against source checkout)"];
  }

  const lines = diff.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    return ["(no file changes vs source checkout HEAD)"];
  }

  return lines.map((line) => `- ${line}`);
}

function buildWhatChangedLines(
  config: GrillConfig,
  session: SessionState,
  git: GitRunner = createProcessGitRunner(),
): string[] {
  const lines = [
    "### Completed plan steps",
    ...listCompletedPlanStepLines(config, session),
    "",
    "### Parent branch diff (vs source checkout HEAD)",
  ];

  const sourceCheckout = normalizeSourceCheckoutPath(session);
  if (!sourceCheckout) {
    lines.push("(source checkout path not recorded)");
    return lines;
  }

  lines.push(...listParentDiffLines(sourceCheckout, parentBranchName(session.sessionId), git));
  return lines;
}

export function writeFileAtomic(absolutePath: string, content: string): void {
  const directory = dirname(absolutePath);
  mkdirSync(directory, { recursive: true });
  const tempPath = `${absolutePath}.${process.pid}.tmp`;
  writeFileSync(tempPath, content);
  try {
    renameSync(tempPath, absolutePath);
  } catch (renameError) {
    try {
      rmSync(tempPath, { force: true });
    } catch {
    }
    throw renameError;
  }
}

export function buildServiceSummaryContent(input: ServiceSummaryInput): string {
  const lines = [
    "# Service Summary",
    "",
    "## Dish",
    input.dishId,
    "",
    "## Parent worktree",
    `Path: ${input.parentWorktreePath ?? "(not recorded)"}`,
    `Branch: ${input.parentBranch}`,
    "",
    "## What changed",
    ...input.whatChangedLines,
    "",
    "## Outcome",
    `Phase: ${input.phase}`,
    `Plating: ${describePlatingOutcome(input)}`,
  ];

  if (input.lastVerdict) {
    lines.push(`Last verdict: ${input.lastVerdict}`);
  }

  if (input.recoveryNotes?.trim()) {
    lines.push("", "## Recovery", input.recoveryNotes.trim());
  }

  lines.push(
    "",
    "## Integrate",
    "To merge the parent worktree into your original checkout:",
    "",
    "```",
    input.integrateCommand,
    "```",
    "",
  );

  return lines.join("\n");
}

export function buildServiceSummaryInput(
  config: GrillConfig,
  session: SessionState,
  git: GitRunner = createProcessGitRunner(),
): ServiceSummaryInput {
  return {
    dishId: session.sessionId,
    phase: session.phase,
    parentWorktreePath: session.parentWorktreePath,
    parentBranch: parentBranchName(session.sessionId),
    whatChangedLines: buildWhatChangedLines(config, session, git),
    lastVerdict: session.lastVerdict,
    lastTestExitCode: session.lastTestExitCode,
    recoveryNotes: session.recoveryNotes,
    integrateCommand: `cook integrate ${session.sessionId}`,
  };
}

export function writeServiceSummary(config: GrillConfig, session: SessionState): string {
  const absolutePath = serviceSummaryAbsolutePath(config, session.sessionId);
  const content = buildServiceSummaryContent(buildServiceSummaryInput(config, session));
  const previous = existsSync(absolutePath) ? readFileSync(absolutePath, "utf8") : null;
  if (previous === content) {
    return absolutePath;
  }
  writeFileAtomic(absolutePath, content);
  return absolutePath;
}

export function readServiceSummary(config: GrillConfig, dishId: string): string | null {
  const absolutePath = serviceSummaryAbsolutePath(config, dishId);
  if (!existsSync(absolutePath)) {
    return null;
  }
  return readFileSync(absolutePath, "utf8");
}

export function finalizeDishTerminalState(config: GrillConfig, session: SessionState): void {
  if (session.phase !== "done" && session.phase !== "failed") {
    return;
  }
  writeServiceSummary(config, session);
  session.serviceSummaryPath = serviceSummaryHarnessPath(config, session.sessionId);
  saveSession(config, session);
  log(config, session, `service summary written to ${session.serviceSummaryPath}`);
}

export function ensureServiceSummaryForTerminalDish(
  config: GrillConfig,
  session: SessionState,
): string | null {
  if (session.phase !== "done" && session.phase !== "failed") {
    return null;
  }
  const existing = readServiceSummary(config, session.sessionId);
  if (existing !== null) {
    return existing;
  }
  finalizeDishTerminalState(config, session);
  return readServiceSummary(config, session.sessionId);
}

export function normalizeSourceCheckoutPath(session: SessionState): string | null {
  const raw = session.sourceCheckoutPath?.trim();
  return raw ? resolve(raw) : null;
}
