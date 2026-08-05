import { Agent } from "@cursor/sdk";
import { ProviderFatalError } from "../../agents/errors.js";
import type { GrillConfig } from "../../types/types.js";
import { log } from "../../kitchen/state.js";
import type { ForagerRunParams } from "../../agents/provider.js";
import type { AgentRole } from "../../types/usage.js";
import { emitPromptResultEvents, modelLabel, recordUsage, withAgentDeadline } from "./cursor-shared.js";
import {
  classifyProviderError,
  formatAgentRunFailure,
  toProviderStartupFatalError,
  toRecoverableSessionError,
} from "./cursor-errors.js";

export async function runCursorForager(
  config: GrillConfig,
  params: ForagerRunParams,
): Promise<string> {
  const model = config.forager ?? config.cook;
  log(config, null, `forager (${modelLabel(model)}, ${params.source}) running`);
  try {
    const result = await withAgentDeadline(config, "forager", () =>
      Agent.prompt(params.prompt, {
        apiKey: config.apiKey,
        model,
        local: { cwd: params.cwd, settingSources: [] },
      }),
    );
    if (result.status === "error") {
      throw new ProviderFatalError(formatAgentRunFailure("forager", result));
    }
    if (result.status === "cancelled") {
      throw new ProviderFatalError(formatAgentRunFailure("forager", result, "cancelled"));
    }
    emitPromptResultEvents("forager", result, params.hooks);
    recordUsage(config, "forager" as AgentRole, result, params.hooks);
    const output = result.result ?? "";
    if (!output.trim()) {
      throw new ProviderFatalError(formatAgentRunFailure("forager", result, "empty output"));
    }
    return output;
  } catch (err) {
    if (err instanceof ProviderFatalError) {
      throw err;
    }
    if (classifyProviderError(err) === "recoverable") {
      throw toRecoverableSessionError(err);
    }
    throw toProviderStartupFatalError(err, "forager");
  }
}
