import { Agent } from "@cursor/sdk";
import type { GrillConfig } from "../../types/types.js";
import { log } from "../../kitchen/state.js";
import type { AgentRunHooks } from "../../agents/hooks.js";
import { emitPromptResultEvents, modelLabel, recordUsage, withAgentDeadline } from "./cursor-shared.js";
import {
  classifyProviderError,
  toProviderStartupFatalError,
  toRecoverableSessionError,
} from "./cursor-errors.js";

export async function runCursorTaster(
  config: GrillConfig,
  prompt: string,
  hooks?: AgentRunHooks,
): Promise<string> {
  const model = config.taster ?? config.cook;
  log(config, null, `taster (${modelLabel(model)}) running`);
  try {
    const result = await withAgentDeadline(config, "taster", () =>
      Agent.prompt(prompt, {
        apiKey: config.apiKey,
        model,
        local: { cwd: config.cwd, settingSources: [] },
      }),
    );
    if (result.status === "error") {
      throw new Error(`taster run failed: ${result.result ?? result.id}`);
    }
    emitPromptResultEvents("taster", result, hooks);
    recordUsage(config, "taster", result, hooks);
    return result.result ?? "";
  } catch (err) {
    if (classifyProviderError(err) === "recoverable") {
      throw toRecoverableSessionError(err);
    }
    throw toProviderStartupFatalError(err, "taster");
  }
}
