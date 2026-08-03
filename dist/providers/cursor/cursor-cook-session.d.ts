import type { GrillConfig } from "../../types/types.js";
import type { CookSessionPort, CreateCookSessionParams } from "../../agents/provider.js";
export declare class CursorCookSession implements CookSessionPort {
    private readonly config;
    private readonly params;
    private agent;
    private existingSessionId?;
    constructor(config: GrillConfig, params: CreateCookSessionParams);
    private agentOptions;
    private notifySessionId;
    private disposeAgent;
    private createFreshAgent;
    open(): Promise<void>;
    get sessionId(): string | undefined;
    private runPrompt;
    send(prompt: string): Promise<string>;
    cancelActiveRun(): Promise<void>;
    close(): Promise<void>;
}
