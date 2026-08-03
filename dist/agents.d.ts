import type { GrillConfig } from "./types/types.js";
import { type AgentRole, type UsageSnapshot } from "./types/usage.js";
export interface AgentRunHooks {
    logUsage?: boolean;
    onUsage?: (role: AgentRole, usage: UsageSnapshot | undefined) => void;
}
export declare function runChef(config: GrillConfig, prompt: string, hooks?: AgentRunHooks): Promise<string>;
export declare class CookSession {
    private readonly config;
    private existingAgentId?;
    private readonly onAgentIdChange?;
    private readonly hooks?;
    private agent;
    constructor(config: GrillConfig, existingAgentId?: string | undefined, onAgentIdChange?: ((agentId: string) => void) | undefined, hooks?: AgentRunHooks | undefined);
    private agentOptions;
    private notifyAgentId;
    private disposeAgent;
    private createFreshAgent;
    open(): Promise<void>;
    get agentId(): string | undefined;
    private runPrompt;
    send(prompt: string): Promise<string>;
    cancelActiveRun(): Promise<void>;
    close(): Promise<void>;
}
