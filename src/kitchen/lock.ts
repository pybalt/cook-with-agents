import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmdirSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { Worker } from "node:worker_threads";
import type { GrillConfig } from "../types/types.js";
import { ensureHarnessDir, harnessRoot } from "./state.js";
import { writeFileAtomic } from "./service-summary.js";

const LOCK_FILE_NAME = "kitchen.lock";

export const STALE_HEARTBEAT_MS = 120000;
export const TAKEOVER_GRACE_MS = 10000;
export const HEARTBEAT_INTERVAL_MS = 30000;
const PROCESS_IDENTITY_TOLERANCE_MS = 15 * 60 * 1000;
const WORKER_STOP_GRACE_MS = 100;

export class LockHeldError extends Error {
  readonly holderPid: number | null;

  constructor(holderPid: number | null, hint?: string) {
    super(
      (holderPid != null
        ? `kitchen already has a service in progress (pid ${holderPid})`
        : "kitchen already has a service in progress") + (hint ? ` — ${hint}` : ""),
    );
    this.name = "LockHeldError";
    this.holderPid = holderPid;
  }
}

export class LockCorruptError extends Error {
  constructor(message = "kitchen.lock is corrupt and may be held by a live process") {
    super(message);
    this.name = "LockCorruptError";
  }
}

export class LockLostError extends Error {
  constructor(message = "kitchen.lock ownership lost — stop mutating state immediately") {
    super(message);
    this.name = "LockLostError";
  }
}

export interface HarnessLock {
  readonly ownerToken: string;
  heartbeat(): void;
  release(): void;
  refreshHeartbeat(): void;
  beginLongOperation(staleThresholdMs: number): void;
  endLongOperation(): void;
}

export interface AcquireHarnessLockOptions {
  dishId?: string;
  takeoverStale?: boolean;
}

export interface LockFileV2 {
  version: 2;
  ownerToken: string;
  pid: number;
  dishId?: string;
  cwd: string;
  startedAt: string;
  heartbeatAt: string;
  longOpUntil?: string;
}

type ParsedLock =
  | { kind: "v2"; contents: LockFileV2 }
  | { kind: "legacy"; pid: number }
  | { kind: "corrupt"; pid?: number };

function lockFilePath(config: GrillConfig): string {
  return join(harnessRoot(config), LOCK_FILE_NAME);
}

function readLockFile(lockPath: string): string | null {
  if (!existsSync(lockPath)) return null;
  try {
    return readFileSync(lockPath, "utf8");
  } catch {
    return null;
  }
}

function extractPartialPid(trimmed: string): number | undefined {
  try {
    const parsed = JSON.parse(trimmed) as { pid?: number };
    if (
      typeof parsed.pid === "number" &&
      Number.isInteger(parsed.pid) &&
      parsed.pid > 0
    ) {
      return parsed.pid;
    }
  } catch {
    const match = trimmed.match(/"pid"\s*:\s*(\d+)/);
    if (match) {
      const pid = Number.parseInt(match[1]!, 10);
      if (Number.isInteger(pid) && pid > 0) {
        return pid;
      }
    }
  }
  return undefined;
}

function parseLockContents(raw: string): ParsedLock {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: "corrupt" };

  try {
    const parsed = JSON.parse(trimmed) as Partial<LockFileV2>;
    if (
      parsed.version === 2 &&
      typeof parsed.ownerToken === "string" &&
      parsed.ownerToken.length > 0 &&
      typeof parsed.pid === "number" &&
      Number.isInteger(parsed.pid) &&
      parsed.pid > 0
    ) {
      return {
        kind: "v2",
        contents: {
          version: 2,
          ownerToken: parsed.ownerToken,
          pid: parsed.pid,
          dishId: typeof parsed.dishId === "string" ? parsed.dishId : undefined,
          cwd: typeof parsed.cwd === "string" ? parsed.cwd : "",
          startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : "",
          heartbeatAt: typeof parsed.heartbeatAt === "string" ? parsed.heartbeatAt : "",
          longOpUntil:
            typeof parsed.longOpUntil === "string" ? parsed.longOpUntil : undefined,
        },
      };
    }
    const partialPid = extractPartialPid(trimmed);
    if (partialPid !== undefined) {
      return { kind: "corrupt", pid: partialPid };
    }
  } catch {
    const partialPid = extractPartialPid(trimmed);
    if (partialPid !== undefined) {
      return { kind: "corrupt", pid: partialPid };
    }
  }

  const legacyPid = Number.parseInt(trimmed, 10);
  if (Number.isInteger(legacyPid) && legacyPid > 0) {
    return { kind: "legacy", pid: legacyPid };
  }

  return { kind: "corrupt" };
}

function holderPidFromParsed(parsed: ParsedLock): number | null {
  if (parsed.kind === "v2") return parsed.contents.pid;
  if (parsed.kind === "legacy") return parsed.pid;
  if (parsed.kind === "corrupt" && parsed.pid !== undefined) return parsed.pid;
  return null;
}

function heartbeatAtFromParsed(parsed: ParsedLock): string | null {
  if (parsed.kind === "v2") {
    return parsed.contents.heartbeatAt || null;
  }
  return null;
}

function longOpUntilFromParsed(parsed: ParsedLock): string | null {
  if (parsed.kind === "v2") {
    return parsed.contents.longOpUntil ?? null;
  }
  return null;
}

function lockContentsFromParsed(parsed: ParsedLock): LockFileV2 | null {
  if (parsed.kind === "v2") return parsed.contents;
  return null;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return false;
    if (code === "EPERM") return true;
    return false;
  }
}

function getProcessStartTimeMs(pid: number): number | null {
  if (process.platform === "win32") {
    const result = spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue; if ($p) { [DateTimeOffset]::Parse($p.CreationDate.ToString()).UtcDateTime.ToString('o') }`,
      ],
      { encoding: "utf8", timeout: 5000 },
    );
    const text = (result.stdout ?? "").trim();
    if (!text) return null;
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed : null;
  }

  if (process.platform === "linux") {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const closeParen = stat.lastIndexOf(")");
      if (closeParen < 0) return null;
      const fields = stat.slice(closeParen + 2).split(" ");
      const starttime = Number.parseInt(fields[19] ?? "", 10);
      if (!Number.isFinite(starttime)) return null;
      const bootStat = readFileSync("/proc/stat", "utf8");
      const btimeMatch = bootStat.match(/btime\s+(\d+)/);
      if (!btimeMatch) return null;
      const bootMs = Number.parseInt(btimeMatch[1]!, 10) * 1000;
      const clockTick = 100;
      return bootMs + Math.floor((starttime / clockTick) * 1000);
    } catch {
      return null;
    }
  }

  const result = spawnSync("ps", ["-p", String(pid), "-o", "lstart="], {
    encoding: "utf8",
    timeout: 5000,
  });
  const text = (result.stdout ?? "").trim();
  if (!text) return null;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}

function processMatchesLockIdentity(pid: number, lock: LockFileV2): boolean {
  const lockStartMs = Date.parse(lock.startedAt);
  if (!Number.isFinite(lockStartMs)) return false;
  const processStartMs = getProcessStartTimeMs(pid);
  if (processStartMs === null) return false;
  return Math.abs(processStartMs - lockStartMs) <= PROCESS_IDENTITY_TOLERANCE_MS;
}

function effectiveStaleThresholdMs(parsed: ParsedLock): number {
  const longOpUntil = longOpUntilFromParsed(parsed);
  if (longOpUntil) {
    const untilMs = Date.parse(longOpUntil);
    if (Number.isFinite(untilMs) && untilMs > Date.now()) {
      return STALE_HEARTBEAT_MS * 4;
    }
  }
  return STALE_HEARTBEAT_MS;
}

function isHeartbeatStale(heartbeatAt: string | null, thresholdMs: number): boolean {
  if (!heartbeatAt) return false;
  const parsed = Date.parse(heartbeatAt);
  if (!Number.isFinite(parsed)) return false;
  return Date.now() - parsed > thresholdMs;
}

function requestCooperativeShutdown(pid: number, lock: LockFileV2): void {
  if (!processMatchesLockIdentity(pid, lock)) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
  }
}

function sleepSync(ms: number): void {
  const buffer = new SharedArrayBuffer(4);
  const view = new Int32Array(buffer);
  Atomics.wait(view, 0, 0, ms);
}

function tryUnlink(lockPath: string): void {
  try {
    unlinkSync(lockPath);
  } catch {
  }
}

function writeV2LockExclusive(lockPath: string, contents: LockFileV2): boolean {
  try {
    const fd = openSync(lockPath, "wx");
    try {
      writeSync(fd, `${JSON.stringify(contents)}\n`);
    } finally {
      closeSync(fd);
    }
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
}

function buildV2Contents(
  ownerToken: string,
  pid: number,
  config: GrillConfig,
  dishId?: string,
): LockFileV2 {
  const now = new Date().toISOString();
  const processStartMs = getProcessStartTimeMs(pid);
  return {
    version: 2,
    ownerToken,
    pid,
    dishId,
    cwd: resolve(config.cwd),
    startedAt: processStartMs !== null ? new Date(processStartMs).toISOString() : now,
    heartbeatAt: now,
  };
}

function readV2Lock(lockPath: string): LockFileV2 | null {
  const raw = readLockFile(lockPath);
  if (!raw) return null;
  const parsed = parseLockContents(raw);
  if (parsed.kind !== "v2") return null;
  return parsed.contents;
}

function mutationGuardPath(lockPath: string): string {
  return `${lockPath}.mut`;
}

function withLockMutationGuard<T>(lockPath: string, fn: () => T): T {
  const guard = mutationGuardPath(lockPath);
  const started = Date.now();
  while (true) {
    try {
      mkdirSync(guard);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
        throw err;
      }
      if (Date.now() - started > 5000) {
        try {
          rmdirSync(guard);
        } catch {
        }
      }
      sleepSync(5);
    }
  }
  try {
    return fn();
  } finally {
    try {
      rmdirSync(guard);
    } catch {
    }
  }
}

function updateHeartbeatOnDisk(lockPath: string, ownerToken: string): boolean {
  return withLockMutationGuard(lockPath, () => {
    const contents = readV2Lock(lockPath);
    if (!contents || contents.ownerToken !== ownerToken) return false;
    contents.heartbeatAt = new Date().toISOString();
    try {
      writeFileAtomic(lockPath, `${JSON.stringify(contents)}\n`);
      return true;
    } catch {
      return false;
    }
  });
}

function setLongOperationOnDisk(
  lockPath: string,
  ownerToken: string,
  staleThresholdMs: number,
): boolean {
  return withLockMutationGuard(lockPath, () => {
    const contents = readV2Lock(lockPath);
    if (!contents || contents.ownerToken !== ownerToken) return false;
    contents.longOpUntil = new Date(Date.now() + staleThresholdMs).toISOString();
    contents.heartbeatAt = new Date().toISOString();
    try {
      writeFileAtomic(lockPath, `${JSON.stringify(contents)}\n`);
      return true;
    } catch {
      return false;
    }
  });
}

function clearLongOperationOnDisk(lockPath: string, ownerToken: string): boolean {
  return withLockMutationGuard(lockPath, () => {
    const contents = readV2Lock(lockPath);
    if (!contents || contents.ownerToken !== ownerToken) return false;
    delete contents.longOpUntil;
    contents.heartbeatAt = new Date().toISOString();
    try {
      writeFileAtomic(lockPath, `${JSON.stringify(contents)}\n`);
      return true;
    } catch {
      return false;
    }
  });
}

function removeLockIfTokenMatches(lockPath: string, ownerToken: string): void {
  withLockMutationGuard(lockPath, () => {
    const contents = readV2Lock(lockPath);
    if (!contents || contents.ownerToken !== ownerToken) return;
    tryUnlink(lockPath);
  });
}

function assertLockOwnership(lockPath: string, ownerToken: string): void {
  const contents = readV2Lock(lockPath);
  if (!contents || contents.ownerToken !== ownerToken) {
    throw new LockLostError();
  }
}

const HEARTBEAT_WORKER_SOURCE = `
const { workerData } = require("node:worker_threads");
const { mkdirSync, readFileSync, rmdirSync } = require("node:fs");
const { writeFileSync } = require("node:fs");

function withGuard(fn) {
  const guard = workerData.lockPath + ".mut";
  const started = Date.now();
  while (true) {
    try {
      mkdirSync(guard);
      break;
    } catch (err) {
      if (!err || err.code !== "EEXIST") {
        return;
      }
      if (Date.now() - started > 5000) {
        try { rmdirSync(guard); } catch {}
      }
      const sab = new SharedArrayBuffer(4);
      Atomics.wait(new Int32Array(sab), 0, 0, 5);
    }
  }
  try {
    fn();
  } finally {
    try { rmdirSync(guard); } catch {}
  }
}

function tick() {
  withGuard(() => {
    try {
      const raw = readFileSync(workerData.lockPath, "utf8").trim();
      const parsed = JSON.parse(raw);
      if (parsed.ownerToken !== workerData.ownerToken) {
        return;
      }
      parsed.heartbeatAt = new Date().toISOString();
      writeFileSync(workerData.lockPath, JSON.stringify(parsed) + "\\n");
    } catch {
    }
  });
}

setInterval(tick, workerData.intervalMs);
`;

function startBackgroundHeartbeatWorker(lockPath: string, ownerToken: string): Worker {
  const worker = new Worker(HEARTBEAT_WORKER_SOURCE, {
    eval: true,
    workerData: { lockPath, ownerToken, intervalMs: HEARTBEAT_INTERVAL_MS },
  });
  worker.unref();
  return worker;
}

function handleLiveHolder(
  lock: LockFileV2,
  parsed: ParsedLock,
  takeoverStale: boolean,
  lockPath: string,
): void {
  const holderPid = lock.pid;
  const staleThreshold = effectiveStaleThresholdMs(parsed);
  const stale = isHeartbeatStale(lock.heartbeatAt, staleThreshold);
  if (!stale) {
    throw new LockHeldError(holderPid);
  }

  if (process.platform === "win32" && !takeoverStale) {
    throw new LockHeldError(
      holderPid,
      "a stale live holder can only be signalled with --takeover-stale",
    );
  }

  const onDiskBefore = readV2Lock(lockPath);
  if (
    !onDiskBefore ||
    onDiskBefore.ownerToken !== lock.ownerToken ||
    onDiskBefore.pid !== lock.pid
  ) {
    throw new LockHeldError(holderPidFromParsed(parseLockContents(readLockFile(lockPath) ?? "")));
  }

  if (!processMatchesLockIdentity(holderPid, lock)) {
    throw new LockHeldError(holderPid, "lock pid does not match holder process identity");
  }

  requestCooperativeShutdown(holderPid, lock);
  sleepSync(TAKEOVER_GRACE_MS);

  const onDiskAfter = readV2Lock(lockPath);
  if (
    onDiskAfter &&
    onDiskAfter.ownerToken === lock.ownerToken &&
    onDiskAfter.pid === holderPid &&
    isProcessAlive(holderPid) &&
    processMatchesLockIdentity(holderPid, lock)
  ) {
    throw new LockHeldError(holderPid);
  }

  if (!takeoverStale) {
    throw new LockHeldError(holderPid);
  }

  const finalOnDisk = readV2Lock(lockPath);
  if (
    finalOnDisk &&
    finalOnDisk.ownerToken === lock.ownerToken &&
    finalOnDisk.pid === holderPid &&
    isProcessAlive(holderPid) &&
    processMatchesLockIdentity(holderPid, lock)
  ) {
    throw new LockHeldError(holderPid);
  }

  if (
    finalOnDisk &&
    finalOnDisk.ownerToken === lock.ownerToken &&
    finalOnDisk.pid === holderPid
  ) {
    tryUnlink(lockPath);
  }
}

function reclaimExistingLock(
  lockPath: string,
  parsed: ParsedLock,
  takeoverStale: boolean,
  ourPid: number,
): void {
  const holderPid = holderPidFromParsed(parsed);

  if (parsed.kind === "corrupt") {
    if (holderPid !== null && isProcessAlive(holderPid)) {
      throw new LockCorruptError();
    }
    tryUnlink(lockPath);
    return;
  }

  if (holderPid === null) {
    tryUnlink(lockPath);
    return;
  }

  if (holderPid === ourPid) {
    const lock = lockContentsFromParsed(parsed);
    if (lock && processMatchesLockIdentity(holderPid, lock)) {
      throw new LockHeldError(holderPid, "lock already held by this process");
    }
    tryUnlink(lockPath);
    return;
  }

  if (!isProcessAlive(holderPid)) {
    tryUnlink(lockPath);
    return;
  }

  const lock = lockContentsFromParsed(parsed);
  if (!lock) {
    throw new LockHeldError(holderPid);
  }

  if (!processMatchesLockIdentity(holderPid, lock)) {
    const processStartMs = getProcessStartTimeMs(holderPid);
    const lockStartMs = Date.parse(lock.startedAt);
    if (
      processStartMs !== null &&
      Number.isFinite(lockStartMs) &&
      processStartMs > lockStartMs + PROCESS_IDENTITY_TOLERANCE_MS
    ) {
      tryUnlink(lockPath);
      return;
    }
    throw new LockHeldError(
      holderPid,
      "lock pid does not match holder process identity",
    );
  }

  handleLiveHolder(lock, parsed, takeoverStale, lockPath);
}

function createHarnessLock(lockPath: string, ownerToken: string): HarnessLock {
  let disposed = false;
  let longOpDepth = 0;
  const heartbeatWorker = startBackgroundHeartbeatWorker(lockPath, ownerToken);

  const stopWorker = (): void => {
    void heartbeatWorker.terminate().catch(() => {});
    sleepSync(WORKER_STOP_GRACE_MS);
  };

  return {
    ownerToken,
    heartbeat() {
      if (disposed) {
        throw new LockLostError();
      }
      if (!updateHeartbeatOnDisk(lockPath, ownerToken)) {
        throw new LockLostError();
      }
    },
    refreshHeartbeat() {
      if (disposed) {
        throw new LockLostError();
      }
      if (!updateHeartbeatOnDisk(lockPath, ownerToken)) {
        throw new LockLostError();
      }
    },
    beginLongOperation(staleThresholdMs: number) {
      if (disposed) {
        throw new LockLostError();
      }
      if (!setLongOperationOnDisk(lockPath, ownerToken, staleThresholdMs)) {
        throw new LockLostError();
      }
      longOpDepth += 1;
    },
    endLongOperation() {
      if (disposed) {
        throw new LockLostError();
      }
      if (longOpDepth > 0) {
        longOpDepth -= 1;
      }
      if (longOpDepth === 0) {
        if (!clearLongOperationOnDisk(lockPath, ownerToken)) {
          throw new LockLostError();
        }
      }
    },
    release() {
      if (disposed) return;
      disposed = true;
      stopWorker();
      removeLockIfTokenMatches(lockPath, ownerToken);
    },
  };
}

export function acquireHarnessLock(
  config: GrillConfig,
  options?: AcquireHarnessLockOptions,
): HarnessLock {
  ensureHarnessDir(config);
  const lockPath = lockFilePath(config);
  const ourPid = process.pid;
  const takeoverStale = options?.takeoverStale ?? false;
  const dishId = options?.dishId;
  const ownerToken = randomUUID();

  const raw = readLockFile(lockPath);
  if (raw !== null) {
    const parsed = parseLockContents(raw);
    reclaimExistingLock(lockPath, parsed, takeoverStale, ourPid);
  }

  const contents = buildV2Contents(ownerToken, ourPid, config, dishId);
  if (!writeV2LockExclusive(lockPath, contents)) {
    const retryRaw = readLockFile(lockPath);
    if (retryRaw !== null) {
      const parsed = parseLockContents(retryRaw);
      const holderPid = holderPidFromParsed(parsed);
      const lock = lockContentsFromParsed(parsed);
      if (
        holderPid !== null &&
        holderPid !== ourPid &&
        isProcessAlive(holderPid) &&
        lock &&
        processMatchesLockIdentity(holderPid, lock) &&
        !isHeartbeatStale(lock.heartbeatAt, effectiveStaleThresholdMs(parsed))
      ) {
        throw new LockHeldError(holderPid);
      }
      reclaimExistingLock(lockPath, parsed, takeoverStale, ourPid);
    }
    if (!writeV2LockExclusive(lockPath, contents)) {
      const holderPid =
        retryRaw !== null ? holderPidFromParsed(parseLockContents(retryRaw)) : null;
      throw new LockHeldError(holderPid);
    }
  }

  return createHarnessLock(lockPath, ownerToken);
}
