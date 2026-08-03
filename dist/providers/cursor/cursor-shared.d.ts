import type { GrillConfig, ModelConfig } from "../../types/types.js";
import { type AgentRole } from "../../types/usage.js";
import type { AgentRunHooks } from "../../agents/hooks.js";
export declare function recordUsage(config: GrillConfig, role: AgentRole, result: unknown, hooks?: AgentRunHooks): void;
export declare function modelLabel(model: ModelConfig): string;
export declare function agentLocalOptions(config: GrillConfig): {
    runtime: "local";
    cwd: string;
};
