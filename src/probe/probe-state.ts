import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { randomBytes } from "node:crypto";
import {
  assertSafeSessionId,
  formatLogLine,
  harnessRoot,
  isSafeSessionId,
} from "../kitchen/state.js";
import { redactSecrets } from "../kitchen/secrets.js";
import type { ProbePhase, ProbeSessionState } from "../types/probe.js";
import type { GrillConfig } from "../types/types.js";

const CURRENT_PROBE_POINTER = "CURRENT_PROBE";
const PROBES_DIR = "probes";

function pathEscapesRoot(root: string, target: string, allowEqual: boolean): boolean {
  const rel = relative(resolve(root), resolve(target));
  if (!allowEqual && rel === "") return true;
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

function assertPathInsideRoot(root: string, target: string): void {
  if (pathEscapesRoot(root, target, false)) {
    throw new Error(`Path escapes probes root: ${target}`);
  }
}

function assertPathInsideProbe(probeDirPath: string, target: string): void {
  if (pathEscapesRoot(probeDirPath, target, true)) {
    throw new Error(`Path escapes probe directory: ${target}`);
  }
}

export function probesRoot(config: GrillConfig): string {
  return join(harnessRoot(config), PROBES_DIR);
}

export function probeDir(config: GrillConfig, probeId: string): string {
  assertSafeSessionId(probeId);
  const root = resolve(probesRoot(config));
  const dir = resolve(root, probeId);
  assertPathInsideRoot(root, dir);
  return dir;
}

export function probePathFor(config: GrillConfig, probeId: string, name: string): string {
  const dir = probeDir(config, probeId);
  const target = resolve(dir, name);
  assertPathInsideProbe(dir, target);
  return target;
}

export function probeHarnessRelativePath(
  config: GrillConfig,
  probeId: string,
  name: string,
): string {
  return `${config.kitchenDir}/${PROBES_DIR}/${probeId}/${name}`;
}

function ensureProbeHarnessDir(config: GrillConfig): string {
  const root = harnessRoot(config);
  mkdirSync(root, { recursive: true });
  mkdirSync(probesRoot(config), { recursive: true });
  return root;
}

function currentProbePointerPath(config: GrillConfig): string {
  return join(harnessRoot(config), CURRENT_PROBE_POINTER);
}

function readCurrentProbeIdRaw(config: GrillConfig): string | null {
  const pointer = currentProbePointerPath(config);
  if (!existsSync(pointer)) return null;
  const id = readFileSync(pointer, "utf8").trim();
  return id || null;
}

export function clearCurrentProbeId(config: GrillConfig): void {
  const pointer = currentProbePointerPath(config);
  if (existsSync(pointer)) rmSync(pointer);
}

export function readCurrentProbeId(config: GrillConfig): string | null {
  const pointer = currentProbePointerPath(config);
  if (!existsSync(pointer)) return null;
  const id = readFileSync(pointer, "utf8").trim();
  if (!id) return null;
  assertSafeSessionId(id);
  return id;
}

export function writeCurrentProbeId(config: GrillConfig, probeId: string): void {
  assertSafeSessionId(probeId);
  ensureProbeHarnessDir(config);
  writeFileSync(currentProbePointerPath(config), `${probeId}\n`);
}

function newProbeId(): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const suffix = randomBytes(2).toString("hex");
  return `${stamp}-${suffix}`;
}

export interface ProbeEntry {
  id: string;
  path: string;
  mtimeMs: number;
}

export interface ProbeSummary {
  id: string;
  mtimeMs: number;
  phase?: ProbePhase;
  brief?: string;
  isCurrent: boolean;
}

export function listProbes(config: GrillConfig): ProbeEntry[] {
  const root = probesRoot(config);
  if (!existsSync(root)) return [];

  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && isSafeSessionId(d.name))
    .map((d) => {
      const path = join(root, d.name);
      return {
        id: d.name,
        path,
        mtimeMs: statSync(path).mtimeMs,
      };
    })
    .sort((a, b) => a.mtimeMs - b.mtimeMs);
}

export function listProbeSummaries(config: GrillConfig): ProbeSummary[] {
  const currentId = readCurrentProbeId(config);
  return listProbes(config).map((entry) => {
    const sessionPath = join(entry.path, "session.json");
    let phase: ProbePhase | undefined;
    let brief: string | undefined;
    if (existsSync(sessionPath)) {
      const state = JSON.parse(readFileSync(sessionPath, "utf8")) as ProbeSessionState;
      phase = state.phase;
      brief = state.brief;
    }
    return {
      id: entry.id,
      mtimeMs: entry.mtimeMs,
      phase,
      brief,
      isCurrent: entry.id === currentId,
    };
  });
}

export function pruneProbes(config: GrillConfig, protectId?: string | null): string[] {
  if (protectId) assertSafeSessionId(protectId);
  ensureProbeHarnessDir(config);
  const now = Date.now();
  const ttlMs = config.sessionTtlDays * 24 * 60 * 60 * 1000;
  const deleted: string[] = [];

  const root = resolve(probesRoot(config));

  const protectedIds = new Set<string>();
  if (protectId) protectedIds.add(protectId);
  const currentId = readCurrentProbeId(config);
  if (currentId) protectedIds.add(currentId);

  const isProtected = (id: string) => protectedIds.has(id);

  for (const entry of listProbes(config)) {
    if (isProtected(entry.id)) continue;
    if (now - entry.mtimeMs <= ttlMs) continue;
    assertPathInsideRoot(root, entry.path);
    rmSync(entry.path, { recursive: true, force: true });
    deleted.push(entry.id);
  }

  let remaining = listProbes(config);
  while (remaining.length > config.maxSessions) {
    const victim = remaining.find((p) => !isProtected(p.id));
    if (!victim) break;
    assertPathInsideRoot(root, victim.path);
    rmSync(victim.path, { recursive: true, force: true });
    deleted.push(victim.id);
    remaining = listProbes(config);
  }

  const currentIdRaw = readCurrentProbeIdRaw(config);
  if (currentIdRaw && deleted.includes(currentIdRaw)) {
    clearCurrentProbeId(config);
  }

  return deleted;
}

export function loadProbeById(config: GrillConfig, probeId: string): ProbeSessionState | null {
  assertSafeSessionId(probeId);
  const sessionPath = probePathFor(config, probeId, "session.json");
  if (!existsSync(sessionPath)) return null;
  const state = JSON.parse(readFileSync(sessionPath, "utf8")) as ProbeSessionState;
  if (!state.probeId) {
    state.probeId = probeId;
  } else {
    assertSafeSessionId(state.probeId);
  }
  return state;
}

export function resolveProbeId(config: GrillConfig, probeId?: string): string | null {
  if (probeId) {
    assertSafeSessionId(probeId);
    return probeId;
  }
  return readCurrentProbeId(config);
}

export function loadProbe(config: GrillConfig): ProbeSessionState | null {
  const probeId = readCurrentProbeId(config);
  if (!probeId) return null;
  return loadProbeById(config, probeId);
}

function serializeProbeState(probe: ProbeSessionState): string {
  return JSON.stringify(probe, null, 2);
}

export function saveProbe(config: GrillConfig, probe: ProbeSessionState): void {
  assertSafeSessionId(probe.probeId);
  ensureProbeHarnessDir(config);
  mkdirSync(probeDir(config, probe.probeId), { recursive: true });
  probe.updatedAt = new Date().toISOString();
  writeFileSync(
    probePathFor(config, probe.probeId, "session.json"),
    serializeProbeState(probe),
  );
  writeCurrentProbeId(config, probe.probeId);
}

export function initProbe(config: GrillConfig, brief: string): ProbeSessionState {
  ensureProbeHarnessDir(config);
  const probeId = newProbeId();

  const dir = probeDir(config, probeId);
  mkdirSync(dir, { recursive: true });
  mkdirSync(probePathFor(config, probeId, "findings"), { recursive: true });
  mkdirSync(probePathFor(config, probeId, "patches"), { recursive: true });

  const probe: ProbeSessionState = {
    probeId,
    brief,
    phase: "plan-angles",
    sourceCheckoutPath: resolve(config.cwd),
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  writeFileSync(probePathFor(config, probeId, "BRIEF.md"), `# Brief\n\n${brief}\n`);
  saveProbe(config, probe);
  return probe;
}

export function logProbe(
  config: GrillConfig,
  probe: ProbeSessionState,
  message: string,
): void {
  const safeMessage = redactSecrets(message, config.apiKey);
  const line = formatLogLine(safeMessage);
  const dir = probeDir(config, probe.probeId);
  if (!existsSync(dir)) return;
  const logPath = probePathFor(config, probe.probeId, "run.log");
  const prev = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
  writeFileSync(logPath, prev + line);
}
