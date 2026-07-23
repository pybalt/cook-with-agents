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
  isCurrent: boolean;
}

export interface DishStatusSummary {
  dishId: string;
  phase: SessionState["phase"];
  sliceIndex: number;
  lastVerdict?: SessionState["lastVerdict"];
  iteration: number;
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
      return `${marker}${row.id}  mtime=${mtime}  phase=${phase}  lastVerdict=${verdict}`;
    })
    .join("\n");
}

export function formatStatusSummary(summary: DishStatusSummary): string {
  const verdict = summary.lastVerdict ?? "-";
  return [
    `dish=${summary.dishId}`,
    `phase=${summary.phase}`,
    `sliceIndex=${summary.sliceIndex}`,
    `lastVerdict=${verdict}`,
    `iteration=${summary.iteration}`,
    `spec=${summary.specPath}`,
    `plan=${summary.planPath}`,
    `review=${summary.reviewPath}`,
    `sessionJson=${summary.sessionPath}`,
  ].join("\n");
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
