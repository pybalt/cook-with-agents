import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parentBranchName } from "./worktrees/paths.js";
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
): ServiceSummaryInput {
  return {
    dishId: session.sessionId,
    phase: session.phase,
    parentWorktreePath: session.parentWorktreePath,
    parentBranch: parentBranchName(session.sessionId),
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
  writeFileSync(absolutePath, content);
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

export function resolveSourceCheckoutPath(
  config: GrillConfig,
  session: SessionState,
): string {
  return resolve(session.sourceCheckoutPath ?? config.cwd);
}
