export interface UsageSnapshot {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    reasoningTokens?: number;
}
export interface SessionUsage {
    chef?: UsageSnapshot;
    cook?: UsageSnapshot;
}
export type AgentRole = "chef" | "cook";
export declare function extractUsage(result: unknown): UsageSnapshot | undefined;
export declare function formatUsageLine(role: AgentRole, usage: UsageSnapshot | undefined): string;
export declare function accumulateSessionUsage(current: SessionUsage | undefined, role: AgentRole, usage: UsageSnapshot): SessionUsage;
