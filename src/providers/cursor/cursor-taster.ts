import { Agent } from "@cursor/sdk";
import type { GrillConfig } from "../../types/types.js";
import { log } from "../../kitchen/state.js";
import type { AgentRunHooks } from "../../agents/hooks.js";
import { drainRunEvents, modelLabel, recordUsage, withAgentDeadline } from "./cursor-shared.js";
import {
  classifyProviderError,
  throwMappedAgentRunFailure,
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
  let agent: Awaited<ReturnType<typeof Agent.create>> | undefined;
  try {
    agent = await Agent.create({
      apiKey: config.apiKey,
      model,
      local: { cwd: config.cwd, settingSources: [] },
    });
    const activeAgent = agent;
    const result = await withAgentDeadline(config, "taster", async () => {
      const run = await activeAgent.send(prompt);
      await drainRunEvents(run, "taster", hooks);
      return run.wait();
    });
    if (result.status === "error") {
      throwMappedAgentRunFailure("taster", result);
    }
    recordUsage(config, "taster", result, hooks);
    return result.result ?? "";
  } catch (err) {
    if (classifyProviderError(err) === "recoverable") {
      throw toRecoverableSessionError(err);
    }
    throw toProviderStartupFatalError(err, "taster");
  } finally {
    if (agent) {
      try {
        await agent[Symbol.asyncDispose]();
      } catch {
      }
    }
  }
}
