import type { GrillConfig } from "../types/types.js";
import type { AgentRunHooks } from "./hooks.js";
export type { AgentRunHooks } from "./hooks.js";
export declare function runChef(config: GrillConfig, prompt: string, hooks?: AgentRunHooks): Promise<string>;
export declare class CookSession {
    private readonly session;
    constructor(config: GrillConfig, existingAgentId?: string, onAgentIdChange?: (agentId: string) => void, hooks?: AgentRunHooks);
    get agentId(): string | undefined;
    send(prompt: string): Promise<string>;
    cancelActiveRun(): Promise<void>;
    close(): Promise<void>;
}
