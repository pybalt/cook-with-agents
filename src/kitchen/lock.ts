import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join, resolve } from "node:path";
import type { GrillConfig } from "../types/types.js";
import { ensureHarnessDir, harnessRoot } from "./state.js";
import { writeFileAtomic } from "./service-summary.js";

const LOCK_FILE_NAME = "kitchen.lock";

export const STALE_HEARTBEAT_MS = 120000;
export const TAKEOVER_GRACE_MS = 10000;
export const HEARTBEAT_INTERVAL_MS = 30000;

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

export interface HarnessLock {
  readonly ownerToken: string;
  heartbeat(): boolean;
  release(): void;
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

function isHeartbeatStale(heartbeatAt: string | null, thresholdMs: number): boolean {
  if (!heartbeatAt) return false;
  const parsed = Date.parse(heartbeatAt);
  if (!Number.isFinite(parsed)) return false;
  return Date.now() - parsed > thresholdMs;
}

function requestCooperativeShutdown(pid: number): void {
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
  return {
    version: 2,
    ownerToken,
    pid,
    dishId,
    cwd: resolve(config.cwd),
    startedAt: now,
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

function updateHeartbeatOnDisk(lockPath: string, ownerToken: string): boolean {
  const contents = readV2Lock(lockPath);
  if (!contents || contents.ownerToken !== ownerToken) return false;
  contents.heartbeatAt = new Date().toISOString();
  try {
    writeFileAtomic(lockPath, `${JSON.stringify(contents)}\n`);
    return true;
  } catch {
    return false;
  }
}

function removeLockIfTokenMatches(lockPath: string, ownerToken: string): void {
  const contents = readV2Lock(lockPath);
  if (!contents || contents.ownerToken !== ownerToken) return;
  tryUnlink(lockPath);
}

function handleLiveHolder(
  holderPid: number,
  heartbeatAt: string | null,
  takeoverStale: boolean,
  lockPath: string,
): void {
  const stale = isHeartbeatStale(heartbeatAt, STALE_HEARTBEAT_MS);
  if (!stale) {
    throw new LockHeldError(holderPid);
  }

  if (process.platform === "win32" && !takeoverStale) {
    throw new LockHeldError(
      holderPid,
      "a stale live holder can only be signalled with --takeover-stale",
    );
  }

  requestCooperativeShutdown(holderPid);
  sleepSync(TAKEOVER_GRACE_MS);

  if (isProcessAlive(holderPid)) {
    throw new LockHeldError(holderPid);
  }

  if (!takeoverStale) {
    throw new LockHeldError(holderPid);
  }

  tryUnlink(lockPath);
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
    tryUnlink(lockPath);
    return;
  }

  if (!isProcessAlive(holderPid)) {
    tryUnlink(lockPath);
    return;
  }

  const heartbeatAt = heartbeatAtFromParsed(parsed);
  handleLiveHolder(holderPid, heartbeatAt, takeoverStale, lockPath);
}

function createHarnessLock(lockPath: string, ownerToken: string): HarnessLock {
  let disposed = false;
  return {
    ownerToken,
    heartbeat() {
      if (disposed) return false;
      return updateHeartbeatOnDisk(lockPath, ownerToken);
    },
    release() {
      if (disposed) return;
      disposed = true;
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
