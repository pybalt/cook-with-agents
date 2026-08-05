import type { AgentRole, UsageSnapshot } from "../types/usage.js";

export type AgentStreamEventKind =
  | "thinking"
  | "assistant"
  | "tool_call"
  | "status";

export interface AgentStreamEvent {
  role: AgentRole;
  kind: AgentStreamEventKind;
  text?: string;
  toolName?: string;
  toolStatus?: "running" | "completed" | "error";
  agentId?: string;
  stepId?: string;
  angleId?: string;
}

export interface AgentRunHooks {
  logUsage?: boolean;
  onUsage?: (role: AgentRole, usage: UsageSnapshot | undefined) => void;
  onEvent?: (event: AgentStreamEvent) => void;
}

export function withEventContext(
  hooks: AgentRunHooks | undefined,
  context: { stepId?: string; angleId?: string },
): AgentRunHooks | undefined {
  if (!hooks?.onEvent) return hooks;
  const base = hooks.onEvent;
  return {
    ...hooks,
    onEvent: (event) => base({ ...event, ...context }),
  };
}
