import { appendFileSync, existsSync, readFileSync } from "node:fs";
import type { AgentStreamEvent } from "../agents/hooks.js";
import type { AgentRole } from "../types/usage.js";
import type { GrillConfig } from "../types/types.js";
import { redactSecrets } from "./secrets.js";
import { probePathFor } from "../probe/probe-state.js";
import { pathFor } from "./state.js";

export const EVENTS_FILE = "events.jsonl";
export const EVENT_TEXT_CAP = 6_000;

export interface StepCommit {
  sha: string;
  author: string;
  ts: number;
  subject: string;
  harness: boolean;
}

export type KitchenEventKind =
  | AgentStreamEvent["kind"]
  | "commits";

export interface KitchenEvent {
  ts: string;
  kind: KitchenEventKind;
  role?: AgentRole;
  stepId?: string;
  angleId?: string;
  phase?: string;
  agentId?: string;
  text?: string;
  toolName?: string;
  toolStatus?: string;
  commits?: StepCommit[];
}

export interface SequencedKitchenEvent extends KitchenEvent {
  seq: number;
}

function capText(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  if (text.length <= EVENT_TEXT_CAP) return text;
  return `${text.slice(0, EVENT_TEXT_CAP)}…`;
}

function sanitizeEvent(config: GrillConfig, event: KitchenEvent): KitchenEvent {
  const redact = (value: string | undefined): string | undefined =>
    value === undefined ? undefined : redactSecrets(value, config.apiKey);
  return {
    ...event,
    text: capText(redact(event.text)),
    commits: event.commits?.map((commit) => ({
      ...commit,
      subject: redact(commit.subject) ?? commit.subject,
    })),
  };
}

function appendEventLine(path: string, config: GrillConfig, event: KitchenEvent): void {
  try {
    const line = JSON.stringify(sanitizeEvent(config, event));
    appendFileSync(path, `${line}\n`, "utf8");
  } catch {
  }
}

export function appendDishEvent(
  config: GrillConfig,
  sessionId: string,
  event: Omit<KitchenEvent, "ts"> & { ts?: string },
): void {
  appendEventLine(pathFor(config, sessionId, EVENTS_FILE), config, {
    ...event,
    ts: event.ts ?? new Date().toISOString(),
  });
}

export function appendProbeEvent(
  config: GrillConfig,
  probeId: string,
  event: Omit<KitchenEvent, "ts"> & { ts?: string },
): void {
  appendEventLine(probePathFor(config, probeId, EVENTS_FILE), config, {
    ...event,
    ts: event.ts ?? new Date().toISOString(),
  });
}

function readEventsFile(path: string, limit: number): SequencedKitchenEvent[] {
  if (!existsSync(path)) return [];
  let lines: string[];
  try {
    lines = readFileSync(path, "utf8").split("\n");
  } catch {
    return [];
  }
  const events: SequencedKitchenEvent[] = [];
  let seq = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    seq += 1;
    try {
      events.push({ ...(JSON.parse(line) as KitchenEvent), seq });
    } catch {
    }
  }
  return limit > 0 ? events.slice(-limit) : events;
}

export function readDishEvents(
  config: GrillConfig,
  sessionId: string,
  limit = 0,
): SequencedKitchenEvent[] {
  return readEventsFile(pathFor(config, sessionId, EVENTS_FILE), limit);
}

export function readProbeEvents(
  config: GrillConfig,
  probeId: string,
  limit = 0,
): SequencedKitchenEvent[] {
  return readEventsFile(probePathFor(config, probeId, EVENTS_FILE), limit);
}

export function dishEventSink(
  config: GrillConfig,
  sessionId: string,
  context: () => { phase?: string },
): (event: AgentStreamEvent) => void {
  return (event) => {
    try {
      appendDishEvent(config, sessionId, { ...event, phase: context().phase });
    } catch {
    }
  };
}

export function probeEventSink(
  config: GrillConfig,
  probeId: string,
  context: () => { phase?: string },
): (event: AgentStreamEvent) => void {
  return (event) => {
    try {
      appendProbeEvent(config, probeId, { ...event, phase: context().phase });
    } catch {
    }
  };
}
