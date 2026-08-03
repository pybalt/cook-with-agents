import type { AgentPhaseOutcome } from "../agents/agent-phase-outcome.js";
import type { GrillConfig, SessionState } from "../types/types.js";
export declare function runAgentPhaseCall<T>(config: GrillConfig, session: SessionState, phaseLabel: string, fn: () => Promise<T>): Promise<AgentPhaseOutcome<T>>;
