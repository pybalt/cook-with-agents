import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { GrillConfig } from "../types/types.js";
import {
  acquireHarnessLock,
  LockCorruptError,
  LockHeldError,
  LockLostError,
  STALE_HEARTBEAT_MS,
} from "../kitchen/lock.js";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`lock selfcheck failed: ${message}`);
  }
}

function makeConfig(cwd: string): GrillConfig {
  return {
    chef: { id: "test" },
    cook: { id: "test" },
    cwd,
    kitchenDir: ".kitchen-lock-selfcheck",
    testCommand: "true",
    testCommands: ["true"],
    platingCourses: [{ kind: "command", command: "true" }],
    maxIterations: 1,
    maxFixAttemptsPerSlice: 1,
    maxParallelSteps: 4,
    maxTransportRetries: 3,
    persistExecutorSession: true,
    sessionTtlDays: 15,
    maxSessions: 10,
    apiKey: "test",
  };
}

function lockPath(config: GrillConfig): string {
  return join(resolve(config.cwd, config.kitchenDir), "kitchen.lock");
}

function readV2Lock(lockFile: string): {
  version: number;
  ownerToken: string;
  pid: number;
  heartbeatAt: string;
} | null {
  if (!existsSync(lockFile)) return null;
  try {
    const parsed = JSON.parse(readFileSync(lockFile, "utf8").trim()) as {
      version?: number;
      ownerToken?: string;
      pid?: number;
      heartbeatAt?: string;
    };
    if (
      parsed.version === 2 &&
      typeof parsed.ownerToken === "string" &&
      typeof parsed.pid === "number" &&
      typeof parsed.heartbeatAt === "string"
    ) {
      return {
        version: parsed.version,
        ownerToken: parsed.ownerToken,
        pid: parsed.pid,
        heartbeatAt: parsed.heartbeatAt,
      };
    }
  } catch {
    return null;
  }
  return null;
}

function deadChildPid(): number {
  const result = spawnSync(process.execPath, ["-e", "process.exit(0)"], { encoding: "utf8" });
  assert(result.pid != null && result.pid > 0, "spawnSync should return child pid");
  return result.pid;
}

function staleIso(): string {
  return new Date(Date.now() - STALE_HEARTBEAT_MS - 1000).toISOString();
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

function assertThrowsLockLost(fn: () => void, label: string): void {
  try {
    fn();
    throw new Error(`lock selfcheck failed: expected LockLostError for ${label}`);
  } catch (err) {
    assert(err instanceof LockLostError, `${label} should throw LockLostError`);
  }
}

function runLockSelfcheck(): void {
  const cwd = mkdtempSync(join(tmpdir(), "grill-lock-selfcheck-"));
  const config = makeConfig(cwd);
  const spawnedHolders: ReturnType<typeof spawn>[] = [];

  const trackHolder = (holder: ReturnType<typeof spawn>): ReturnType<typeof spawn> => {
    spawnedHolders.push(holder);
    return holder;
  };

  try {
    const lock = acquireHarnessLock(config);
    assert(existsSync(lockPath(config)), "acquire should create kitchen.lock");
    const v2 = readV2Lock(lockPath(config));
    assert(v2 !== null, "acquire should write v2 lock JSON");
    const acquiredV2 = v2!;
    assert(acquiredV2.ownerToken === lock.ownerToken, "lock should expose matching ownerToken");
    lock.release();
    assert(!existsSync(lockPath(config)), "release should remove kitchen.lock");
    assertThrowsLockLost(() => lock.heartbeat(), "heartbeat after release");
    assert(!existsSync(lockPath(config)), "heartbeat after release should be a no-op");

    const stalePid = deadChildPid();
    writeFileSync(lockPath(config), `${stalePid}\n`);
    const reclaimed = acquireHarnessLock(config);
    assert(existsSync(lockPath(config)), "stale reclaim should recreate kitchen.lock");
    const migrated = readV2Lock(lockPath(config));
    assert(migrated !== null, "dead-PID reclaim should migrate legacy lock to v2");
    reclaimed.release();

    writeFileSync(lockPath(config), "not-json-and-not-pid\n");
    const abandoned = acquireHarnessLock(config);
    assert(readV2Lock(lockPath(config)) !== null, "abandoned corrupt lock should be reclaimed to v2");
    abandoned.release();

    const liveLock = acquireHarnessLock(config);
    const livePath = lockPath(config);
    const staleHeartbeatIso = "2000-01-01T00:00:00.000Z";
    const staleContents = readV2Lock(livePath)!;
    staleContents.heartbeatAt = staleHeartbeatIso;
    writeFileSync(livePath, `${JSON.stringify(staleContents)}\n`);
    liveLock.heartbeat();
    const afterHeartbeat = readV2Lock(livePath)!.heartbeatAt;
    assert(
      afterHeartbeat !== staleHeartbeatIso,
      "matching ownerToken heartbeat should update heartbeatAt",
    );
    assert(
      Date.parse(afterHeartbeat) > Date.parse(staleHeartbeatIso),
      "heartbeat should refresh heartbeatAt beyond the stale timestamp",
    );

    const wrongTokenContents = readV2Lock(livePath)!;
    wrongTokenContents.ownerToken = "wrong-owner-token";
    writeFileSync(livePath, `${JSON.stringify(wrongTokenContents)}\n`);
    assertThrowsLockLost(() => liveLock.heartbeat(), "wrong ownerToken heartbeat");
    const afterWrongHeartbeat = readV2Lock(livePath)!.heartbeatAt;
    assert(
      afterWrongHeartbeat === wrongTokenContents.heartbeatAt,
      "wrong ownerToken heartbeat should not mutate lock",
    );
    liveLock.release();
    assert(existsSync(livePath), "wrong-owner release should not delete another owner's lock");

    const owned = acquireHarnessLock(config);
    const ownedPath = lockPath(config);
    const otherToken = readV2Lock(ownedPath)!;
    otherToken.ownerToken = "other-owner";
    writeFileSync(ownedPath, `${JSON.stringify(otherToken)}\n`);
    owned.release();
    assert(existsSync(ownedPath), "release with mismatched on-disk token should not unlink lock");

    const livePath2 = lockPath(config);
    const staleAt = staleIso();
    const holderScript = `
      const fs = require("node:fs");
      const lockPath = process.argv[2];
      const staleAt = process.argv[3];
      process.on("SIGTERM", () => {});
      const startedAt = new Date().toISOString();
      const contents = {
        version: 2,
        ownerToken: "holder-token",
        pid: process.pid,
        cwd: process.cwd(),
        startedAt,
        heartbeatAt: staleAt,
      };
      fs.writeFileSync(lockPath, JSON.stringify(contents) + "\\n");
      setInterval(() => {}, 1000);
    `;
    const holderPath = join(cwd, "holder.js");
    writeFileSync(holderPath, holderScript);
    const holder = trackHolder(
      spawn(process.execPath, [holderPath, livePath2, staleAt], {
        cwd,
        stdio: "ignore",
      }),
    );
    assert(holder.pid != null, "holder spawn should return pid");
    let holderReady = false;
    for (let i = 0; i < 50; i++) {
      const onDisk = readV2Lock(livePath2);
      if (onDisk && onDisk.pid === holder.pid) {
        holderReady = true;
        break;
      }
      spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 50)"]);
    }
    assert(holderReady, "holder should write stale v2 lock");

    const killCalls: { pid: number; signal: string | number | undefined }[] = [];
    const originalKill = process.kill;
    if (process.platform === "win32") {
      process.kill = ((pid: number, signal?: string | number) => {
        killCalls.push({ pid, signal });
        return originalKill.call(process, pid, signal as never);
      }) as typeof process.kill;
    }
    let stealThrew = false;
    try {
      acquireHarnessLock(config, { takeoverStale: false });
    } catch (err) {
      stealThrew = true;
      assert(err instanceof LockHeldError, "live stale lock without takeover should throw LockHeldError");
      assert((err as LockHeldError).holderPid === holder.pid, "live stale lock error should include holder pid");
    } finally {
      if (process.platform === "win32") {
        process.kill = originalKill;
      }
    }
    assert(stealThrew, "live stale lock without takeover should not steal");
    if (process.platform === "win32") {
      assert(
        !killCalls.some((call) => call.pid === holder.pid && call.signal === "SIGTERM"),
        "win32 stale live holder without takeoverStale must not be signalled",
      );
    }
    assert(readV2Lock(livePath2)?.ownerToken === "holder-token", "holder lock should remain after failed steal");

    try {
      holder.kill("SIGKILL");
    } catch {
    }
    spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 100)"]);

    const takeoverHolderPath = join(cwd, "takeover-holder.js");
    writeFileSync(takeoverHolderPath, holderScript);
    const takeoverLivePath = lockPath(config);
    const takeoverHolder = trackHolder(
      spawn(process.execPath, [takeoverHolderPath, takeoverLivePath, staleAt], {
        cwd,
        stdio: "ignore",
      }),
    );
    assert(takeoverHolder.pid != null, "takeover holder spawn should return pid");
    let takeoverHolderReady = false;
    for (let i = 0; i < 50; i++) {
      const onDisk = readV2Lock(takeoverLivePath);
      if (onDisk && onDisk.pid === takeoverHolder.pid && onDisk.ownerToken === "holder-token") {
        takeoverHolderReady = true;
        break;
      }
      spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 50)"]);
    }
    assert(takeoverHolderReady, "takeover holder should write stale v2 lock");

    let takeoverStealThrew = false;
    let takeoverLock: ReturnType<typeof acquireHarnessLock> | null = null;
    try {
      takeoverLock = acquireHarnessLock(config, { takeoverStale: true });
    } catch (err) {
      takeoverStealThrew = true;
      assert(err instanceof LockHeldError, "live stale lock with takeover should throw when holder survives grace");
    }
    if (isProcessAlive(takeoverHolder.pid!)) {
      assert(takeoverStealThrew, "live holder surviving grace must not be stolen even with takeoverStale");
      assert(readV2Lock(takeoverLivePath)?.ownerToken === "holder-token", "holder lock should remain after failed takeover steal");
    } else {
      assert(!takeoverStealThrew, "takeover should reclaim when holder exits after grace");
      assert(takeoverLock !== null, "takeover reclaim should return a lock");
      takeoverLock!.release();
    }

    try {
      takeoverHolder.kill("SIGKILL");
    } catch {
    }
    spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 100)"]);

    const corruptLiveCwd = mkdtempSync(join(tmpdir(), "grill-lock-corrupt-live-"));
    const corruptLiveConfig = makeConfig(corruptLiveCwd);
    mkdirSync(resolve(corruptLiveCwd, corruptLiveConfig.kitchenDir), { recursive: true });
    const corruptChild = trackHolder(
      spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: "ignore",
      }),
    );
    assert(corruptChild.pid != null, "corrupt live holder spawn should return pid");
    writeFileSync(
      lockPath(corruptLiveConfig),
      `{"pid":${corruptChild.pid},"broken":true`,
    );
    let corruptLiveThrew = false;
    try {
      acquireHarnessLock(corruptLiveConfig);
    } catch (err) {
      corruptLiveThrew = true;
      assert(err instanceof LockCorruptError, "corrupt lock with live pid should fail closed");
    }
    assert(corruptLiveThrew, "corrupt lock with live pid must fail closed");
    try {
      corruptChild.kill("SIGKILL");
    } catch {
    }
    rmSync(resolve(corruptLiveCwd, corruptLiveConfig.kitchenDir), { recursive: true, force: true });
    rmSync(corruptLiveCwd, { recursive: true, force: true });

    const lockErr = new LockHeldError(9999);
    assert(
      lockErr.message === "kitchen already has a service in progress (pid 9999)",
      "lock busy message should use kitchen voice",
    );

    const corruptErr = new LockCorruptError();
    assert(
      corruptErr.message === "kitchen.lock is corrupt and may be held by a live process",
      "corrupt lock message should describe fail-closed case",
    );

    const lostErr = new LockLostError();
    assert(
      lostErr.message === "kitchen.lock ownership lost — stop mutating state immediately",
      "lock lost message should instruct callers to stop mutating state",
    );

    const lockSource = readFileSync(resolve(process.cwd(), "src/kitchen/lock.ts"), "utf8");
    assert(
      lockSource.includes("withLockMutationGuard"),
      "lock mutations must use withLockMutationGuard",
    );
    assert(
      lockSource.includes("mutationGuardPath"),
      "lock heartbeat worker must share a mutation guard path",
    );
  } finally {
    for (const holder of spawnedHolders) {
      try {
        holder.kill("SIGKILL");
      } catch {
      }
    }
    try {
      rmSync(resolve(cwd, config.kitchenDir), { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    } catch {
    }
  }
}

runLockSelfcheck();
