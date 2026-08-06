import type { AgentRole } from "../types/usage.js";
import type { GrillConfig } from "../types/types.js";
import {
  readDishEvents,
  readProbeEvents,
  type SequencedKitchenEvent,
} from "./events.js";

export const TRANSPORT_RESUME_EVENT_LIMIT = 120;
export const TRANSPORT_RESUME_CHAR_CAP = 8_000;

export interface TransportResumeFilter {
  role?: AgentRole;
  stepId?: string;
  angleId?: string;
  phase?: string;
}

function joinChunk(prev: string, next: string): string {
  if (!prev) return next;
  if (!next) return prev;
  const needsSpace =
    !/\s$/.test(prev) && !/^\s/.test(next) && !/^[,.;:!?)\]}]/.test(next);
  return prev + (needsSpace ? " " : "") + next;
}

function formatParagraph(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/([.!?])\s+/g, "$1\n");
}

function matchesFilter(event: SequencedKitchenEvent, filter: TransportResumeFilter): boolean {
  if (filter.role && event.role !== filter.role) return false;
  if (filter.stepId && event.stepId !== filter.stepId) return false;
  if (filter.angleId && event.angleId !== filter.angleId) return false;
  if (filter.phase && event.phase !== filter.phase) return false;
  return true;
}

export function buildTransportResumeBrief(
  events: readonly SequencedKitchenEvent[],
  filter: TransportResumeFilter = {},
  options?: { eventLimit?: number; charCap?: number },
): string {
  const eventLimit = options?.eventLimit ?? TRANSPORT_RESUME_EVENT_LIMIT;
  const charCap = options?.charCap ?? TRANSPORT_RESUME_CHAR_CAP;
  const filtered = events.filter((event) => matchesFilter(event, filter)).slice(-eventLimit);
  if (filtered.length === 0) return "";

  const blocks: string[] = [];
  let thinking = "";
  let assistant = "";

  const flushThinking = (): void => {
    if (!thinking.trim()) return;
    blocks.push(`THINKING:\n${formatParagraph(thinking.trim())}`);
    thinking = "";
  };
  const flushAssistant = (): void => {
    if (!assistant.trim()) return;
    blocks.push(`ASSISTANT:\n${formatParagraph(assistant.trim())}`);
    assistant = "";
  };

  for (const event of filtered) {
    if (event.kind === "thinking") {
      flushAssistant();
      thinking = joinChunk(thinking, event.text ?? "");
      continue;
    }
    if (event.kind === "assistant") {
      flushThinking();
      assistant = joinChunk(assistant, event.text ?? "");
      continue;
    }
    flushThinking();
    flushAssistant();
    if (event.kind === "tool_call") {
      const status = event.toolStatus ? ` (${event.toolStatus})` : "";
      const detail = event.text ? `\n${event.text}` : "";
      blocks.push(`TOOL ${event.toolName ?? "tool"}${status}${detail}`);
      continue;
    }
    if (event.kind === "status" && event.text) {
      blocks.push(`STATUS: ${event.text}`);
      continue;
    }
    if (event.kind === "commits" && event.commits && event.commits.length > 0) {
      const subjects = event.commits.map((c) => c.subject).join(" · ");
      blocks.push(`COMMITS: ${subjects}`);
    }
  }
  flushThinking();
  flushAssistant();

  if (blocks.length === 0) return "";

  let body = blocks.join("\n\n");
  if (body.length > charCap) {
    body = `…\n${body.slice(body.length - charCap)}`;
  }
  return [
    "## Transport resume context",
    "A previous agent run stalled on network/SDK/transport. Continue from this prior stream — do not restart from zero if the work below already advanced the task.",
    "",
    body,
  ].join("\n");
}

export function wrapPromptWithTransportResume(prompt: string, brief: string): string {
  const trimmed = brief.trim();
  if (!trimmed) return prompt;
  return `${trimmed}\n\n---\n\n${prompt}`;
}

export function buildDishTransportResumeBrief(
  config: GrillConfig,
  sessionId: string,
  filter: TransportResumeFilter,
): string {
  return buildTransportResumeBrief(readDishEvents(config, sessionId, TRANSPORT_RESUME_EVENT_LIMIT * 2), filter);
}

export function buildProbeTransportResumeBrief(
  config: GrillConfig,
  probeId: string,
  filter: TransportResumeFilter,
): string {
  return buildTransportResumeBrief(readProbeEvents(config, probeId, TRANSPORT_RESUME_EVENT_LIMIT * 2), filter);
}
