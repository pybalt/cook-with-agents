import { Agent } from "@cursor/sdk";
import type { GrillConfig } from "../../types/types.js";
import { log } from "../../kitchen/state.js";
import type { AgentRunHooks } from "../../agents/hooks.js";
import { emitPromptResultEvents, modelLabel, recordUsage, withAgentDeadline } from "./cursor-shared.js";
import {
  classifyProviderError,
  toChefStartupFatalError,
  toRecoverableSessionError,
} from "./cursor-errors.js";

export async function runCursorChef(
  config: GrillConfig,
  prompt: string,
  hooks?: AgentRunHooks,
): Promise<string> {
  log(config, null, `chef (${modelLabel(config.chef)}) running`);
  try {
    const result = await withAgentDeadline(config, "chef", () =>
      Agent.prompt(prompt, {
        apiKey: config.apiKey,
        model: config.chef,
        local: { cwd: config.cwd, settingSources: [] },
      }),
    );
    if (result.status === "error") {
      throw new Error(`chef run failed: ${result.result ?? result.id}`);
    }
    emitPromptResultEvents("chef", result, hooks);
    recordUsage(config, "chef", result, hooks);
    return result.result ?? "";
  } catch (err) {
    if (classifyProviderError(err) === "recoverable") {
      throw toRecoverableSessionError(err);
    }
    throw toChefStartupFatalError(err);
  }
}
