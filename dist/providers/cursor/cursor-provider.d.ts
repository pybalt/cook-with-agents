import type { GrillConfig } from "../../types/types.js";
import type { AgentProvider, CookSessionPort, CreateCookSessionParams, ForagerRunParams, ProviderCapabilities } from "../../agents/provider.js";
import type { AgentRunHooks } from "../../agents/hooks.js";
export declare class CursorAgentProvider implements AgentProvider {
    private readonly config;
    constructor(config: GrillConfig);
    runChef(prompt: string, hooks?: AgentRunHooks): Promise<string>;
    runTaster(prompt: string, hooks?: AgentRunHooks): Promise<string>;
    runForager(params: ForagerRunParams): Promise<string>;
    capabilities(): ProviderCapabilities;
    createCookSession(params: CreateCookSessionParams): CookSessionPort;
}
