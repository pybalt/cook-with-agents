import { Agent } from "@cursor/sdk";
import { ProviderFatalError } from "../../agents/errors.js";
import type { GrillConfig } from "../../types/types.js";
import { log } from "../../kitchen/state.js";
import type { ForagerRunParams } from "../../agents/provider.js";
import type { AgentRole } from "../../types/usage.js";
import { drainRunEvents, modelLabel, recordUsage, withAgentDeadline } from "./cursor-shared.js";
import {
  classifyProviderError,
  formatAgentRunFailure,
  throwMappedAgentRunFailure,
  toProviderStartupFatalError,
  toRecoverableSessionError,
} from "./cursor-errors.js";

export async function runCursorForager(
  config: GrillConfig,
  params: ForagerRunParams,
): Promise<string> {
  const model = config.forager ?? config.cook;
  log(config, null, `forager (${modelLabel(model)}, ${params.source}) running`);
  let agent: Awaited<ReturnType<typeof Agent.create>> | undefined;
  try {
    agent = await Agent.create({
      apiKey: config.apiKey,
      model,
      local: { cwd: params.cwd, settingSources: [] },
    });
    const activeAgent = agent;
    const result = await withAgentDeadline(config, "forager", async () => {
      const run = await activeAgent.send(params.prompt);
      await drainRunEvents(run, "forager", params.hooks);
      return run.wait();
    });
    if (result.status === "error") {
      throwMappedAgentRunFailure("forager", result);
    }
    if (result.status === "cancelled") {
      throw new ProviderFatalError(formatAgentRunFailure("forager", result, "cancelled"));
    }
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
  } finally {
    if (agent) {
      try {
        await agent[Symbol.asyncDispose]();
      } catch {
      }
    }
  }
}
