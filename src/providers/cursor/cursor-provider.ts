import type { GrillConfig } from "../../types/types.js";
import type {
  AgentProvider,
  CookSessionPort,
  CreateCookSessionParams,
} from "../../agents/provider.js";
import type { AgentRunHooks } from "../../agents/hooks.js";
import { runCursorChef } from "./cursor-chef.js";
import { runCursorTaster } from "./cursor-taster.js";
import { CursorCookSession } from "./cursor-cook-session.js";

export class CursorAgentProvider implements AgentProvider {
  constructor(private readonly config: GrillConfig) {}

  runChef(prompt: string, hooks?: AgentRunHooks): Promise<string> {
    return runCursorChef(this.config, prompt, hooks);
  }

  runTaster(prompt: string, hooks?: AgentRunHooks): Promise<string> {
    return runCursorTaster(this.config, prompt, hooks);
  }

  createCookSession(params: CreateCookSessionParams): CookSessionPort {
    return new CursorCookSession(this.config, params);
  }
}
