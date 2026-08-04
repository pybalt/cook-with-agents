import type { GrillConfig, ModelConfig } from "../../types/types.js";
import { log } from "../../kitchen/state.js";
import { RecoverableSessionError } from "../../agents/errors.js";
import {
  extractUsage,
  formatUsageLine,
  type AgentRole,
} from "../../types/usage.js";
import type { AgentRunHooks } from "../../agents/hooks.js";

export const DEFAULT_AGENT_DEADLINE_MS = 45 * 60 * 1000;

export function agentDeadlineMs(config: GrillConfig): number {
  const deadline = config.agentDeadlineMs;
  if (typeof deadline === "number" && Number.isFinite(deadline) && deadline > 0) {
    return deadline;
  }
  return DEFAULT_AGENT_DEADLINE_MS;
}

export async function withAgentDeadline<T>(
  config: GrillConfig,
  role: string,
  run: () => Promise<T>,
  cancel?: () => Promise<void>,
): Promise<T> {
  const deadlineMs = agentDeadlineMs(config);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  let runPromise: Promise<T> | undefined;
  try {
    runPromise = run();
    const timeoutPromise = new Promise<T>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(
          new RecoverableSessionError(
            `${role} agent call exceeded deadline (${deadlineMs}ms)`,
          ),
        );
      }, deadlineMs);
    });
    return await Promise.race([runPromise, timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    if (timedOut) {
      if (runPromise) {
        void runPromise.catch(() => {});
      }
      if (cancel) {
        try {
          await cancel();
        } catch {
        }
      }
    }
  }
}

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
