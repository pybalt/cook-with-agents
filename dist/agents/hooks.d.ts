import type { AgentRole, UsageSnapshot } from "../types/usage.js";
export interface AgentRunHooks {
    logUsage?: boolean;
    onUsage?: (role: AgentRole, usage: UsageSnapshot | undefined) => void;
}
