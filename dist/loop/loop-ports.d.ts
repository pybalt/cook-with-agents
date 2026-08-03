import type { AgentRunHooks } from "../agents/hooks.js";
import type { AcquireHarnessLockOptions, HarnessLock } from "../kitchen/lock.js";
import type { GrillConfig, TestResult } from "../types/types.js";
export interface CookPort {
    readonly agentId?: string;
    send(prompt: string): Promise<string>;
    cancelActiveRun(): Promise<void>;
    close(): Promise<void>;
}
export interface CreateCookParams {
    config: GrillConfig;
    existingAgentId?: string;
    onAgentIdChange?: (agentId: string | undefined) => void;
    hooks?: AgentRunHooks;
}
export interface SignalShutdownCallbacks {
    onGracefulShutdown: () => void | Promise<void>;
    onForceExit: () => never;
}
export interface LoopPorts {
    runChef: (config: GrillConfig, prompt: string, hooks?: AgentRunHooks) => Promise<string>;
    createCook: (params: CreateCookParams) => CookPort;
    runTests: (config: GrillConfig, hooks?: AgentRunHooks) => Promise<TestResult>;
    acquireHarnessLock: (config: GrillConfig, options?: AcquireHarnessLockOptions) => HarnessLock;
    installSignalHandlers: (callbacks: SignalShutdownCallbacks) => () => void;
}
