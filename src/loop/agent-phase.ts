import type { AgentPhaseOutcome } from "../agents/agent-phase-outcome.js";
import { InvalidAgentOutputError } from "../agents/errors.js";
import type { GrillConfig, SessionState } from "../types/types.js";
import {
  runWithTransportRetry,
  type TransportRetryContext,
  type TransportRetryOptions,
} from "./transport-retry.js";

export async function runAgentPhaseCall<T>(
  config: GrillConfig,
  session: SessionState,
  phaseLabel: string,
  fn: (ctx: TransportRetryContext) => Promise<T>,
  options?: TransportRetryOptions<T>,
): Promise<AgentPhaseOutcome<T>> {
  try {
    const result = await runWithTransportRetry(config, session, phaseLabel, fn, options);
    if (result.status === "exhausted") {
      return { status: "transport-exhausted" };
    }
    return { status: "ok", value: result.value };
  } catch (err) {
    if (err instanceof InvalidAgentOutputError) {
      return { status: "invalid-output", output: err.message };
    }
    throw err;
  }
}
