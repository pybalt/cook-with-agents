import type { ForagerSource } from "../types/probe.js";
import type { AgentRunHooks } from "./hooks.js";
export type { ForagerSource };
export interface ForagerRunParams {
    source: ForagerSource;
    prompt: string;
    cwd: string;
    hooks?: AgentRunHooks;
}
export interface ProviderCapabilities {
    webSearch: boolean;
}
export interface ChefRunner {
    run(prompt: string, hooks?: AgentRunHooks): Promise<string>;
}
export type TasterRunner = (prompt: string, hooks?: AgentRunHooks) => Promise<string>;
export interface CookSessionPort {
    readonly sessionId?: string;
    send(prompt: string): Promise<string>;
    cancelActiveRun(): Promise<void>;
    close(): Promise<void>;
}
export interface CreateCookSessionParams {
    existingSessionId?: string;
    onSessionIdChange?: (id: string | undefined) => void;
    hooks?: AgentRunHooks;
}
export interface AgentProvider {
    runChef(prompt: string, hooks?: AgentRunHooks): Promise<string>;
    runTaster(prompt: string, hooks?: AgentRunHooks): Promise<string>;
    runForager(params: ForagerRunParams): Promise<string>;
    capabilities(): ProviderCapabilities;
    createCookSession(params: CreateCookSessionParams): CookSessionPort;
}
