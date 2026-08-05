import type { SDKMessage } from "@cursor/sdk";
import type { GrillConfig, ModelConfig } from "../../types/types.js";
import { log } from "../../kitchen/state.js";
import { RecoverableSessionError } from "../../agents/errors.js";
import {
  extractUsage,
  formatUsageLine,
  type AgentRole,
} from "../../types/usage.js";
import type { AgentRunHooks } from "../../agents/hooks.js";

const STREAM_TEXT_CAP = 4_000;

function capStreamText(text: string): string {
  return text.length <= STREAM_TEXT_CAP ? text : `${text.slice(0, STREAM_TEXT_CAP)}…`;
}

function summarizePayload(payload: unknown): string | undefined {
  if (payload === undefined || payload === null) return undefined;
  try {
    const json = JSON.stringify(payload);
    if (!json || json === "{}") return undefined;
    return capStreamText(json);
  } catch {
    return undefined;
  }
}

function emitStreamMessage(
  hooks: AgentRunHooks,
  role: AgentRole,
  message: SDKMessage,
): void {
  const onEvent = hooks.onEvent;
  if (!onEvent) return;
  switch (message.type) {
    case "thinking":
      if (message.text.trim()) {
        onEvent({ role, kind: "thinking", text: capStreamText(message.text), agentId: message.agent_id });
      }
      return;
    case "assistant":
      for (const block of message.message.content) {
        if (block.type === "text" && block.text.trim()) {
          onEvent({ role, kind: "assistant", text: capStreamText(block.text), agentId: message.agent_id });
        }
      }
      return;
    case "tool_call":
      onEvent({
        role,
        kind: "tool_call",
        toolName: message.name,
        toolStatus: message.status,
        text: summarizePayload(message.status === "running" ? message.args : (message.result ?? message.args)),
        agentId: message.agent_id,
      });
      return;
    case "status":
      onEvent({
        role,
        kind: "status",
        text: message.message ? `${message.status} — ${message.message}` : message.status,
        agentId: message.agent_id,
      });
      return;
    default:
      return;
  }
}

export interface StreamableAgentRun {
  stream(): AsyncGenerator<SDKMessage>;
}

export async function drainRunEvents(
  run: StreamableAgentRun,
  role: AgentRole,
  hooks?: AgentRunHooks,
): Promise<void> {
  if (!hooks?.onEvent) {
    for await (const _event of run.stream()) {
    }
    return;
  }
  for await (const message of run.stream()) {
    try {
      emitStreamMessage(hooks, role, message);
    } catch {
    }
  }
}

type PromptResultLike = {
  status?: string;
  result?: string | null;
};

export function emitPromptResultEvents(
  role: AgentRole,
  result: PromptResultLike,
  hooks?: AgentRunHooks,
): void {
  const onEvent = hooks?.onEvent;
  if (!onEvent) return;
  try {
    if (result.status && result.status !== "completed") {
      onEvent({ role, kind: "status", text: result.status });
    }
    const text = result.result?.trim();
    if (text) {
      onEvent({ role, kind: "assistant", text: capStreamText(text) });
    }
  } catch {
  }
}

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
