import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import {
  harnessRoot,
  listSessions,
  loadSessionById,
  pathFor,
  readCurrentSessionId,
} from "../kitchen/state.js";
import {
  readDishEvents,
  readProbeEvents,
  type KitchenEventKind,
  type SequencedKitchenEvent,
  type StepCommit,
} from "../kitchen/events.js";
import {
  listProbes,
  loadProbeById,
  probePathFor,
  probesRoot,
  readCurrentProbeId,
} from "../probe/probe-state.js";
import { parsePlanDag } from "../dag/index.js";
import {
  createProcessGitRunner,
  listChildStepCommits,
  listCommitsSinceBase,
  parentBranchName,
  runGitBestEffort,
  worktreeHasGitMarker,
} from "../kitchen/worktrees/index.js";
import type { KeepAwakeStatus } from "../os/keep-awake.js";
import type { GrillConfig, SessionState } from "../types/types.js";
import { renderDashboardHtml } from "./dashboard.js";

const SNAPSHOT_EVENT_LIMIT = 250;
const SNAPSHOT_EVENT_TEXT_CAP = 2_000;
const RUNLOG_TAIL_LINES = 150;
const SSE_POLL_MS = 2_000;
const SSE_HEARTBEAT_MS = 15_000;

export interface UiAgentDescriptor {
  key: string;
  role: "chef" | "cook" | "taster" | "forager" | "burner";
  stepId?: string;
  angleId?: string;
  agentId?: string;
  lastEventTs?: string;
  lastKind?: KitchenEventKind;
  lastToolName?: string;
  eventCount: number;
}

export interface UiStepDescriptor {
  id: string;
  index: number;
  title: string;
  dependsOn: string[];
  done: boolean;
  active: boolean;
}

export interface UiDishSnapshot {
  kind: "dish";
  id: string;
  phase?: string;
  spec: string;
  startedAt?: string;
  updatedAt?: string;
  isCurrent: boolean;
  lastVerdict?: string;
  parentWorktreePath?: string;
  steps: UiStepDescriptor[];
  agents: UiAgentDescriptor[];
  parentCommits: StepCommit[];
  stepCommits: Record<string, StepCommit[]>;
  events: SequencedKitchenEvent[];
  runLog: string[];
}

export interface UiProbeSnapshot {
  kind: "probe";
  id: string;
  phase?: string;
  brief: string;
  startedAt?: string;
  updatedAt?: string;
  isCurrent: boolean;
  angles: { id: string; title: string; source: string }[];
  completedAngleIds: string[];
  blockedAngleIds: string[];
  agents: UiAgentDescriptor[];
  events: SequencedKitchenEvent[];
  runLog: string[];
  findingsPath?: string;
}

export interface UiSnapshot {
  generatedAt: string;
  cwd: string;
  dishes: UiDishSnapshot[];
  probes: UiProbeSnapshot[];
  keepAwake: KeepAwakeStatus;
}

export type UiKitchenSnapshot = Omit<UiSnapshot, "keepAwake">;

type KeepAwakeSource = KeepAwakeStatus | (() => KeepAwakeStatus);

function resolveKeepAwakeStatus(source: KeepAwakeSource): KeepAwakeStatus {
  return typeof source === "function" ? source() : source;
}

function withKeepAwake(kitchen: UiKitchenSnapshot, keepAwake: KeepAwakeSource): UiSnapshot {
  return { ...kitchen, keepAwake: resolveKeepAwakeStatus(keepAwake) };
}

function emptyKitchenSnapshot(config: GrillConfig): UiKitchenSnapshot {
  return { generatedAt: new Date().toISOString(), cwd: config.cwd, dishes: [], probes: [] };
}

function readTailLines(path: string, maxLines: number): string[] {
  if (!existsSync(path)) return [];
  try {
    const lines = readFileSync(path, "utf8").split("\n");
    return lines.filter((line) => line.length > 0).slice(-maxLines);
  } catch {
    return [];
  }
}

function fileMtime(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

function capSnapshotEvents(events: SequencedKitchenEvent[]): SequencedKitchenEvent[] {
  return events.slice(-SNAPSHOT_EVENT_LIMIT).map((event) => ({
    ...event,
    text:
      event.text !== undefined && event.text.length > SNAPSHOT_EVENT_TEXT_CAP
        ? `${event.text.slice(0, SNAPSHOT_EVENT_TEXT_CAP)}…`
        : event.text,
  }));
}

export function agentKeyFromParts(
  role: string,
  stepId?: string,
  angleId?: string,
  agentId?: string,
): string {
  if (agentId) return agentId;
  const parts = [role];
  if (stepId) parts.push(`step:${stepId}`);
  if (angleId) parts.push(`angle:${angleId}`);
  return parts.join(":");
}

function agentKeyForEvent(event: SequencedKitchenEvent): string | null {
  if (!event.role) return null;
  return agentKeyFromParts(event.role, event.stepId, event.angleId, event.agentId);
}

function mergeAgents(
  agents: Map<string, UiAgentDescriptor>,
  events: SequencedKitchenEvent[],
): void {
  for (const event of events) {
    const key = agentKeyForEvent(event);
    if (!key) continue;
    const existing = agents.get(key);
    if (existing) {
      existing.eventCount += 1;
      if (event.agentId && !existing.agentId) existing.agentId = event.agentId;
      if (!existing.lastEventTs || event.ts > existing.lastEventTs) {
        existing.lastEventTs = event.ts;
        existing.lastKind = event.kind;
        if (event.toolName) existing.lastToolName = event.toolName;
        else if (event.kind !== "tool_call") existing.lastToolName = undefined;
      }
      continue;
    }
    agents.set(key, {
      key,
      role: event.role as UiAgentDescriptor["role"],
      stepId: event.stepId,
      angleId: event.angleId,
      agentId: event.agentId,
      lastEventTs: event.ts,
      lastKind: event.kind,
      lastToolName: event.toolName,
      eventCount: 1,
    });
  }
}

function ensureAgent(
  agents: Map<string, UiAgentDescriptor>,
  descriptor: UiAgentDescriptor,
): void {
  const existing = agents.get(descriptor.key);
  if (!existing) {
    agents.set(descriptor.key, descriptor);
    return;
  }
  if (descriptor.agentId && !existing.agentId) existing.agentId = descriptor.agentId;
}

function readPlanSteps(config: GrillConfig, session: SessionState): UiStepDescriptor[] {
  const planPath = pathFor(config, session.sessionId, "PLAN.md");
  if (!existsSync(planPath)) return [];
  let markdown: string;
  try {
    markdown = readFileSync(planPath, "utf8");
  } catch {
    return [];
  }
  const active = new Set(
    session.currentRankStepIds && session.currentRankStepIds.length > 0
      ? session.currentRankStepIds
      : session.currentRankId
        ? [session.currentRankId]
        : [],
  );
  try {
    return parsePlanDag(markdown).map((step) => ({
      id: step.id,
      index: step.index,
      title: step.title,
      dependsOn: [...step.dependsOn],
      done: step.done,
      active: active.has(step.id),
    }));
  } catch {
    return [];
  }
}

function collectStepCommitsFromEvents(
  events: SequencedKitchenEvent[],
): Record<string, StepCommit[]> {
  const byStep = new Map<string, Map<string, StepCommit>>();
  for (const event of events) {
    if (event.kind !== "commits" || !event.stepId || !event.commits) continue;
    let bucket = byStep.get(event.stepId);
    if (!bucket) {
      bucket = new Map();
      byStep.set(event.stepId, bucket);
    }
    for (const commit of event.commits) {
      bucket.set(commit.sha, commit);
    }
  }
  const result: Record<string, StepCommit[]> = {};
  for (const [stepId, commits] of byStep) {
    result[stepId] = [...commits.values()].sort((a, b) => a.ts - b.ts);
  }
  return result;
}

function dishBaseCommit(session: SessionState): string | undefined {
  const birth = (session as { sourceCheckoutBirth?: { baseCommit?: string } }).sourceCheckoutBirth;
  return birth?.baseCommit;
}

function buildDishSnapshot(
  config: GrillConfig,
  sessionId: string,
  currentId: string | null,
  git: ReturnType<typeof createProcessGitRunner>,
): UiDishSnapshot | null {
  let session: SessionState | null;
  try {
    session = loadSessionById(config, sessionId);
  } catch {
    return null;
  }
  if (!session) return null;

  let events: SequencedKitchenEvent[];
  try {
    events = capSnapshotEvents(readDishEvents(config, sessionId));
  } catch {
    events = [];
  }

  const agents = new Map<string, UiAgentDescriptor>();
  ensureAgent(agents, { key: agentKeyFromParts("chef"), role: "chef", eventCount: 0 });
  mergeAgents(agents, events);
  for (const [stepId, agentId] of Object.entries(session.executorAgentIds ?? {})) {
    ensureAgent(agents, {
      key: agentKeyFromParts("cook", stepId, undefined, agentId),
      role: "cook",
      stepId,
      agentId,
      eventCount: 0,
    });
  }
  if (session.parentExecutorAgentId) {
    ensureAgent(agents, {
      key: agentKeyFromParts("cook", undefined, undefined, session.parentExecutorAgentId),
      role: "cook",
      agentId: session.parentExecutorAgentId,
      eventCount: 0,
    });
  }

  const stepCommits = collectStepCommitsFromEvents(events);
  const childPaths = session.childWorktreePaths ?? {};
  for (const [stepId, childPath] of Object.entries(childPaths)) {
    try {
      if (!existsSync(childPath) || !worktreeHasGitMarker(childPath)) continue;
      const live = listChildStepCommits(childPath, parentBranchName(sessionId), git);
      if (live.length === 0) continue;
      const known = new Map((stepCommits[stepId] ?? []).map((commit) => [commit.sha, commit]));
      for (const commit of live) known.set(commit.sha, commit);
      stepCommits[stepId] = [...known.values()].sort((a, b) => a.ts - b.ts);
    } catch {
    }
  }

  let parentCommits: StepCommit[] = [];
  const parentPath = session.parentWorktreePath;
  const baseCommit = dishBaseCommit(session);
  try {
    if (parentPath && baseCommit && existsSync(parentPath) && worktreeHasGitMarker(parentPath)) {
      parentCommits = listCommitsSinceBase(parentPath, baseCommit, git);
    }
  } catch {
    parentCommits = [];
  }

  return {
    kind: "dish",
    id: sessionId,
    phase: session.phase,
    spec: session.spec,
    startedAt: session.startedAt,
    updatedAt: session.updatedAt,
    isCurrent: sessionId === currentId,
    lastVerdict: session.lastVerdict,
    parentWorktreePath: parentPath,
    steps: readPlanSteps(config, session),
    agents: [...agents.values()],
    parentCommits,
    stepCommits,
    events,
    runLog: readTailLines(pathFor(config, sessionId, "run.log"), RUNLOG_TAIL_LINES),
  };
}

function buildProbeSnapshot(
  config: GrillConfig,
  probeId: string,
  currentId: string | null,
): UiProbeSnapshot | null {
  let probe;
  try {
    probe = loadProbeById(config, probeId);
  } catch {
    return null;
  }
  if (!probe) return null;

  let events: SequencedKitchenEvent[];
  try {
    events = capSnapshotEvents(readProbeEvents(config, probeId));
  } catch {
    events = [];
  }

  const agents = new Map<string, UiAgentDescriptor>();
  ensureAgent(agents, { key: agentKeyFromParts("chef"), role: "chef", eventCount: 0 });
  mergeAgents(agents, events);
  for (const spec of probe.angles ?? []) {
    const key = agentKeyFromParts(
      spec.source === "burner" ? "burner" : "forager",
      undefined,
      spec.id,
    );
    const role = spec.source === "burner" ? "burner" : "forager";
    const existing = agents.get(key);
    if (existing) {
      existing.role = role;
    } else {
      agents.set(key, { key, role, angleId: spec.id, eventCount: 0 });
    }
  }

  return {
    kind: "probe",
    id: probeId,
    phase: probe.phase,
    brief: probe.brief,
    startedAt: probe.startedAt,
    updatedAt: probe.updatedAt,
    isCurrent: probeId === currentId,
    angles: (probe.angles ?? []).map((spec) => ({
      id: spec.id,
      title: spec.brief,
      source: spec.source,
    })),
    completedAngleIds: probe.completedAngleIds ?? [],
    blockedAngleIds: probe.blockedAngleIds ?? [],
    agents: [...agents.values()],
    events,
    runLog: readTailLines(probePathFor(config, probeId, "run.log"), RUNLOG_TAIL_LINES),
    findingsPath: probe.findingsPath,
  };
}

export function buildUiSnapshot(config: GrillConfig): UiKitchenSnapshot {
  let git: ReturnType<typeof createProcessGitRunner>;
  try {
    git = createProcessGitRunner();
  } catch {
    git = createProcessGitRunner();
  }

  let currentDishId: string | null = null;
  let currentProbeId: string | null = null;
  try {
    currentDishId = readCurrentSessionId(config);
  } catch {
  }
  try {
    currentProbeId = readCurrentProbeId(config);
  } catch {
  }

  let dishEntries: ReturnType<typeof listSessions> = [];
  let probeEntries: ReturnType<typeof listProbes> = [];
  try {
    dishEntries = listSessions(config);
  } catch {
  }
  try {
    probeEntries = listProbes(config);
  } catch {
  }

  const dishes = dishEntries
    .slice()
    .reverse()
    .map((entry) => buildDishSnapshot(config, entry.id, currentDishId, git))
    .filter((dish): dish is UiDishSnapshot => dish !== null);

  const probes = probeEntries
    .slice()
    .reverse()
    .map((entry) => buildProbeSnapshot(config, entry.id, currentProbeId))
    .filter((probe): probe is UiProbeSnapshot => probe !== null);

  return {
    generatedAt: new Date().toISOString(),
    cwd: config.cwd,
    dishes,
    probes,
  };
}

function computeKitchenVersion(config: GrillConfig): string {
  const parts: string[] = [];
  let git: ReturnType<typeof createProcessGitRunner>;
  try {
    git = createProcessGitRunner();
  } catch {
    return String(Date.now());
  }

  try {
    const root = harnessRoot(config);
    parts.push(String(fileMtime(join(root, "CURRENT"))));
    parts.push(String(fileMtime(join(root, "CURRENT_PROBE"))));
  } catch {
  }

  try {
    for (const entry of listSessions(config)) {
      parts.push(String(entry.mtimeMs));
      parts.push(String(fileMtime(pathFor(config, entry.id, "events.jsonl"))));
      parts.push(String(fileMtime(pathFor(config, entry.id, "run.log"))));
      parts.push(String(fileMtime(pathFor(config, entry.id, "PLAN.md"))));
      let session: SessionState | null = null;
      try {
        session = loadSessionById(config, entry.id);
      } catch {
      }
      const parentPath = session?.parentWorktreePath;
      if (parentPath && existsSync(parentPath) && worktreeHasGitMarker(parentPath)) {
        try {
          const head = runGitBestEffort(git, parentPath, ["rev-parse", "HEAD"]);
          parts.push(head.stdout.trim());
        } catch {
        }
      }
      for (const childPath of Object.values(session?.childWorktreePaths ?? {})) {
        if (existsSync(childPath) && worktreeHasGitMarker(childPath)) {
          try {
            const head = runGitBestEffort(git, childPath, ["rev-parse", "HEAD"]);
            parts.push(head.stdout.trim());
          } catch {
          }
        }
      }
    }
  } catch {
  }

  try {
    if (existsSync(probesRoot(config))) {
      for (const entry of listProbes(config)) {
        parts.push(String(entry.mtimeMs));
        parts.push(String(fileMtime(probePathFor(config, entry.id, "events.jsonl"))));
        parts.push(String(fileMtime(probePathFor(config, entry.id, "run.log"))));
      }
    }
  } catch {
  }

  return parts.join("|");
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

export interface UiServerHandle {
  port: number;
  url: string;
  close: () => void;
}

export function startUiServer(
  config: GrillConfig,
  requestedPort: number,
  maxPortAttempts = 20,
  keepAwake: KeepAwakeSource,
): Promise<UiServerHandle> {
  const sseClients = new Set<ServerResponse>();
  let lastVersion: string | null = null;
  let lastKitchenSnapshot: UiKitchenSnapshot | null = null;

  const pushSnapshot = (): void => {
    if (sseClients.size === 0) return;
    let version: string;
    try {
      version = computeKitchenVersion(config);
    } catch {
      return;
    }
    if (version === lastVersion) return;
    lastVersion = version;
    let kitchen: UiKitchenSnapshot;
    try {
      kitchen = buildUiSnapshot(config);
    } catch {
      return;
    }
    lastKitchenSnapshot = kitchen;
    const snapshot = withKeepAwake(kitchen, keepAwake);
    const payload = `event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  const pollTimer = setInterval(pushSnapshot, SSE_POLL_MS);
  const heartbeatTimer = setInterval(() => {
    for (const client of sseClients) {
      try {
        client.write(`: heartbeat ${Date.now()}\n\n`);
      } catch {
        sseClients.delete(client);
      }
    }
  }, SSE_HEARTBEAT_MS);

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    try {
      if (url.pathname === "/") {
        const html = renderDashboardHtml();
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        res.end(html);
        return;
      }
      if (url.pathname === "/api/snapshot") {
        let kitchen: UiKitchenSnapshot;
        try {
          kitchen = lastKitchenSnapshot ?? buildUiSnapshot(config);
        } catch {
          kitchen = emptyKitchenSnapshot(config);
        }
        lastKitchenSnapshot = kitchen;
        sendJson(res, 200, withKeepAwake(kitchen, keepAwake));
        return;
      }
      if (url.pathname === "/api/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        let kitchen: UiKitchenSnapshot;
        try {
          kitchen = lastKitchenSnapshot ?? buildUiSnapshot(config);
        } catch {
          kitchen = emptyKitchenSnapshot(config);
        }
        lastKitchenSnapshot = kitchen;
        const snapshot = withKeepAwake(kitchen, keepAwake);
        res.write(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`);
        sseClients.add(res);
        req.on("close", () => {
          sseClients.delete(res);
        });
        return;
      }
      sendJson(res, 404, { error: "not found" });
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  return new Promise((resolvePromise, rejectPromise) => {
    let attempt = 0;
    const tryListen = (): void => {
      const port = requestedPort + attempt;
      server.once("error", (err: NodeJS.ErrnoException) => {
        if (err.code === "EADDRINUSE" && attempt < maxPortAttempts) {
          attempt += 1;
          tryListen();
          return;
        }
        rejectPromise(err);
      });
      server.listen(port, "127.0.0.1", () => {
        const address = server.address() as AddressInfo;
        resolvePromise({
          port: address.port,
          url: `http://127.0.0.1:${address.port}`,
          close: () => {
            clearInterval(pollTimer);
            clearInterval(heartbeatTimer);
            for (const client of sseClients) {
              try {
                client.end();
              } catch {
              }
            }
            server.close();
          },
        });
      });
    };
    tryListen();
  });
}
