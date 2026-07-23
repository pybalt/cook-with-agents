import type { SessionSummary } from "../kitchen/state.js";
import type { GrillConfig, SessionState } from "../types/types.js";
import {
  harnessRelativePath,
  listSessionSummaries,
  loadSession,
  readCurrentSessionId,
} from "../kitchen/state.js";

export interface DishListRow {
  id: string;
  mtimeMs: number;
  phase?: string;
  lastVerdict?: string;
  parentWorktreePath?: string;
  serviceSummaryPath?: string;
  currentRankId?: string;
  isCurrent: boolean;
}

export interface DishStatusSummary {
  dishId: string;
  phase: SessionState["phase"];
  sliceIndex: number;
  lastVerdict?: SessionState["lastVerdict"];
  iteration: number;
  parentWorktreePath?: string;
  serviceSummaryPath?: string;
  currentRankId?: string;
  currentRankStepIds?: string[];
  specPath: string;
  planPath: string;
  reviewPath: string;
  sessionPath: string;
}

export function toDishListRows(summaries: SessionSummary[]): DishListRow[] {
  return summaries.map((summary) => ({
    id: summary.id,
    mtimeMs: summary.mtimeMs,
    phase: summary.phase,
    lastVerdict: summary.lastVerdict,
    parentWorktreePath: summary.parentWorktreePath,
    serviceSummaryPath: summary.serviceSummaryPath,
    currentRankId: summary.currentRankId,
    isCurrent: summary.isCurrent,
  }));
}

export function formatDishesList(rows: DishListRow[]): string {
  if (rows.length === 0) {
    return "(no dishes)";
  }

  return rows
    .map((row) => {
      const marker = row.isCurrent ? "* " : "  ";
      const phase = row.phase ?? "-";
      const verdict = row.lastVerdict ?? "-";
      const mtime = new Date(row.mtimeMs).toISOString();
      const parts = [
        `${marker}${row.id}`,
        `mtime=${mtime}`,
        `phase=${phase}`,
        `lastVerdict=${verdict}`,
      ];
      if (row.parentWorktreePath) {
        parts.push(`parent=${row.parentWorktreePath}`);
      }
      if (row.currentRankId) {
        parts.push(`rank=${row.currentRankId}`);
      }
      if (row.serviceSummaryPath) {
        parts.push(`summary=${row.serviceSummaryPath}`);
      }
      return parts.join("  ");
    })
    .join("\n");
}

export function formatStatusSummary(summary: DishStatusSummary): string {
  const verdict = summary.lastVerdict ?? "-";
  const lines = [
    `dish=${summary.dishId}`,
    `phase=${summary.phase}`,
    `sliceIndex=${summary.sliceIndex}`,
    `lastVerdict=${verdict}`,
    `iteration=${summary.iteration}`,
  ];
  if (summary.parentWorktreePath) {
    lines.push(`parentWorktreePath=${summary.parentWorktreePath}`);
  }
  if (summary.currentRankId) {
    lines.push(`currentRankId=${summary.currentRankId}`);
  }
  if (summary.currentRankStepIds && summary.currentRankStepIds.length > 0) {
    lines.push(`currentRankStepIds=${summary.currentRankStepIds.join(",")}`);
  }
  if (summary.serviceSummaryPath) {
    lines.push(`serviceSummaryPath=${summary.serviceSummaryPath}`);
  }
  lines.push(
    `spec=${summary.specPath}`,
    `plan=${summary.planPath}`,
    `review=${summary.reviewPath}`,
    `sessionJson=${summary.sessionPath}`,
  );
  return lines.join("\n");
}

export function buildStatusSummary(
  config: GrillConfig,
  session: SessionState,
): DishStatusSummary {
  const dishId = session.sessionId;
  return {
    dishId,
    phase: session.phase,
    sliceIndex: session.sliceIndex,
    lastVerdict: session.lastVerdict,
    iteration: session.iteration,
    parentWorktreePath: session.parentWorktreePath,
    serviceSummaryPath: session.serviceSummaryPath,
    currentRankId: session.currentRankId,
    currentRankStepIds: session.currentRankStepIds,
    specPath: harnessRelativePath(config, dishId, "SPEC.md"),
    planPath: harnessRelativePath(config, dishId, "PLAN.md"),
    reviewPath: harnessRelativePath(config, dishId, "REVIEW.md"),
    sessionPath: harnessRelativePath(config, dishId, "session.json"),
  };
}

export function printDishes(config: GrillConfig): void {
  const rows = toDishListRows(listSessionSummaries(config));
  console.log(formatDishesList(rows));
}

export function printStatus(config: GrillConfig): number {
  const currentId = readCurrentSessionId(config);
  if (!currentId) {
    console.error(`No CURRENT dish (${config.kitchenDir}/CURRENT missing or empty)`);
    return 1;
  }

  const session = loadSession(config);
  if (!session) {
    console.error(`CURRENT dish missing session.json: ${currentId}`);
    return 1;
  }

  console.log(formatStatusSummary(buildStatusSummary(config, session)));
  return 0;
}
