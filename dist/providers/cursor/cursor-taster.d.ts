import type { GrillConfig } from "../../types/types.js";
import type { AgentRunHooks } from "../../agents/hooks.js";
export declare function runCursorTaster(config: GrillConfig, prompt: string, hooks?: AgentRunHooks): Promise<string>;
