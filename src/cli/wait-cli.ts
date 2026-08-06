import type { GrillRunOptions, SessionState } from "../types/types.js";
import { applyImmutableRunGates } from "../config/config.js";
import {
  loadSessionById,
  resolveDishId,
} from "../kitchen/state.js";
import { ensureServiceSummaryForTerminalDish } from "../kitchen/service-summary.js";
import { installSignalHandlers } from "../loop/signal-shutdown.js";
import { startKeepAwakeForCommand } from "../os/keep-awake-lifecycle.js";
import {
  createWaitSupervisorState,
  decideAfterRunner,
  recordSessionProgress,
  type RunnerOutcome,
} from "./wait-supervisor.js";

const TERMINAL_PHASES = new Set<SessionState["phase"]>(["done", "failed"]);
const SIGNAL_EXIT_CODE = 130;

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => {
    setTimeout(resolveSleep, ms);
  });
}

function isTerminalPhase(phase: SessionState["phase"]): boolean {
  return TERMINAL_PHASES.has(phase);
}

function printTerminalSummary(config: GrillRunOptions, session: SessionState): number {
  const summary = ensureServiceSummaryForTerminalDish(config, session);
  if (summary) {
    process.stdout.write(summary.endsWith("\n") ? summary : `${summary}\n`);
  } else {
    console.error(`Service summary missing for settled dish ${session.sessionId}`);
    return 1;
  }
  return session.phase === "done" ? 0 : 1;
}

export async function runWaitCommand(
  config: GrillRunOptions,
  resumeDish?: (options: GrillRunOptions) => Promise<number>,
): Promise<number> {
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

  if (isTerminalPhase(session.phase)) {
    return printTerminalSummary(config, session);
  }

  if (!config.apiKey) {
    console.error("CURSOR_API_KEY is required to resume a non-terminal dish");
    return 1;
  }

  if (!resumeDish) {
    console.error("cook wait: resume runner not configured");
    return 1;
  }

  const supervisorState = createWaitSupervisorState();
  recordSessionProgress(supervisorState, session);

  const keepAwake = startKeepAwakeForCommand({
    allowDisplaySleep: config.allowDisplaySleep,
    reason: "cook wait",
  });

  const removeSignalHandlers = installSignalHandlers({
    onForceExit: () => {
      keepAwake.release();
      process.exit(SIGNAL_EXIT_CODE);
    },
    onGracefulShutdown: async () => {
      keepAwake.release();
      process.exit(SIGNAL_EXIT_CODE);
    },
  });

  try {
    const gatedConfig: GrillRunOptions = session.runGates
      ? { ...config, ...applyImmutableRunGates(config, session.runGates) }
      : config;

    const resumeOptions: GrillRunOptions = {
      ...gatedConfig,
      command: "run",
      resume: true,
      resumeSessionId: dishId,
      dishId,
      takeoverStale: config.takeoverStale ?? false,
    };

    while (!isTerminalPhase(session.phase)) {
      let outcome: RunnerOutcome;
      try {
        const exitCode = await resumeDish(resumeOptions);
        outcome = { kind: "return", exitCode };
      } catch (error) {
        outcome = { kind: "throw", error };
      }

      const refreshed = loadSessionById(config, dishId);
      if (!refreshed) {
        console.error(`Dish session disappeared while waiting: ${dishId}`);
        return 1;
      }
      session = refreshed;

      if (isTerminalPhase(session.phase)) {
        return printTerminalSummary(config, session);
      }

      const decision = decideAfterRunner(gatedConfig, supervisorState, session, outcome);
      if (decision.action === "fatal") {
        console.error(decision.message);
        return 1;
      }
      if (decision.action === "circuit-break") {
        console.error(decision.message);
        return 1;
      }
      if (decision.action === "backoff") {
        await sleep(decision.backoffMs);
      }
    }

    return printTerminalSummary(config, session);
  } finally {
    removeSignalHandlers();
    keepAwake.release();
  }
}
