import type { AgentRunHooks } from "./hooks.js";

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
  onSessionIdChange?: (id: string) => void;
  hooks?: AgentRunHooks;
}

export interface AgentProvider {
  runChef(prompt: string, hooks?: AgentRunHooks): Promise<string>;
  runTaster(prompt: string, hooks?: AgentRunHooks): Promise<string>;
  createCookSession(params: CreateCookSessionParams): CookSessionPort;
}
