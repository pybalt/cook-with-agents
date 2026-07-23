import type { GrillRunOptions, SessionState } from "../types/types.js";
import {
  loadSessionById,
  resolveDishId,
} from "../kitchen/state.js";
import { readServiceSummary } from "../kitchen/service-summary.js";

const POLL_INTERVAL_MS = 250;

const TERMINAL_PHASES = new Set<SessionState["phase"]>(["done", "failed"]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => {
    setTimeout(resolveSleep, ms);
  });
}

function isTerminalPhase(phase: SessionState["phase"]): boolean {
  return TERMINAL_PHASES.has(phase);
}

export function formatWaitResumeMessage(phase: SessionState["phase"]): string {
  return `Dish is still in phase=${phase} — run cook --resume to continue the harness`;
}

export async function runWaitCommand(config: GrillRunOptions): Promise<number> {
  const dishId = resolveDishId(config, config.dishId);
  if (!dishId) {
    console.error(`No dish id (provide dishId or set ${config.kitchenDir}/CURRENT)`);
    return 1;
  }

  let session = loadSessionById(config, dishId);
  if (!session) {
    console.error(`Dish not found or missing session.json: ${dishId}`);
    return 1;
  }

  while (!isTerminalPhase(session.phase)) {
    await sleep(POLL_INTERVAL_MS);
    const refreshed = loadSessionById(config, dishId);
    if (!refreshed) {
      console.error(`Dish session disappeared while waiting: ${dishId}`);
      return 1;
    }
    session = refreshed;
  }

  const summary = readServiceSummary(config, dishId);
  if (summary) {
    process.stdout.write(summary.endsWith("\n") ? summary : `${summary}\n`);
  } else {
    console.error(`Service summary missing for settled dish ${dishId}`);
    return 1;
  }

  return session.phase === "done" ? 0 : 1;
}
