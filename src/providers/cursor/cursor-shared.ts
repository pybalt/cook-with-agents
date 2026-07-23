import type { GrillConfig, ModelConfig } from "../../types/types.js";
import { log } from "../../kitchen/state.js";
import {
  extractUsage,
  formatUsageLine,
  type AgentRole,
} from "../../types/usage.js";
import type { AgentRunHooks } from "../../agents/hooks.js";

export function recordUsage(
  config: GrillConfig,
  role: AgentRole,
  result: unknown,
  hooks?: AgentRunHooks,
): void {
  if (hooks?.logUsage === false) return;
  const usage = extractUsage(result);
  log(config, null, formatUsageLine(role, usage));
  hooks?.onUsage?.(role, usage);
}

export function modelLabel(model: ModelConfig): string {
  const params = model.params?.map((p) => `${p.id}=${p.value}`).join(", ");
  return params ? `${model.id} (${params})` : model.id;
}

export function agentLocalOptions(config: GrillConfig) {
  return { runtime: "local" as const, cwd: config.cwd };
}
