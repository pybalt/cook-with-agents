import { Agent } from "@cursor/sdk";
import type { GrillConfig } from "../../types/types.js";
import { log } from "../../kitchen/state.js";
import type { AgentRunHooks } from "../../agents/hooks.js";
import { drainRunEvents, modelLabel, recordUsage, withAgentDeadline } from "./cursor-shared.js";
import {
  classifyProviderError,
  throwMappedAgentRunFailure,
  toChefStartupFatalError,
  toRecoverableSessionError,
} from "./cursor-errors.js";

export async function runCursorChef(
  config: GrillConfig,
  prompt: string,
  hooks?: AgentRunHooks,
): Promise<string> {
  log(config, null, `chef (${modelLabel(config.chef)}) running`);
  let agent: Awaited<ReturnType<typeof Agent.create>> | undefined;
  try {
    agent = await Agent.create({
      apiKey: config.apiKey,
      model: config.chef,
      local: { cwd: config.cwd, settingSources: [] },
    });
    const activeAgent = agent;
    const result = await withAgentDeadline(config, "chef", async () => {
      const run = await activeAgent.send(prompt);
      await drainRunEvents(run, "chef", hooks);
      return run.wait();
    });
    if (result.status === "error") {
      throwMappedAgentRunFailure("chef", result);
    }
    recordUsage(config, "chef", result, hooks);
    return result.result ?? "";
  } catch (err) {
    if (classifyProviderError(err) === "recoverable") {
      throw toRecoverableSessionError(err);
    }
    throw toChefStartupFatalError(err);
  } finally {
    if (agent) {
      try {
        await agent[Symbol.asyncDispose]();
      } catch {
      }
    }
  }
}
