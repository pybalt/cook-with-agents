import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { GrillConfig } from "../types/types.js";
import { acquireHarnessLock, LockHeldError } from "../kitchen/lock.js";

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

function deadChildPid(): number {
  const result = spawnSync(process.execPath, ["-e", "process.exit(0)"], { encoding: "utf8" });
  assert(result.pid != null && result.pid > 0, "spawnSync should return child pid");
  return result.pid;
}

function runLockSelfcheck(): void {
  const cwd = mkdtempSync(join(tmpdir(), "grill-lock-selfcheck-"));
  const config = makeConfig(cwd);

  try {
    const lock = acquireHarnessLock(config);
    assert(existsSync(lockPath(config)), "acquire should create kitchen.lock");
    lock.release();
    assert(!existsSync(lockPath(config)), "release should remove kitchen.lock");

    const stalePid = deadChildPid();
    writeFileSync(lockPath(config), `${stalePid}\n`);
    const reclaimed = acquireHarnessLock(config);
    assert(existsSync(lockPath(config)), "stale reclaim should recreate kitchen.lock");
    reclaimed.release();

    const lockErr = new LockHeldError(9999);
    assert(
      lockErr.message === "kitchen already has a service in progress (pid 9999)",
      "lock busy message should use kitchen voice",
    );
  } finally {
    rmSync(resolve(cwd, config.kitchenDir), { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
}

runLockSelfcheck();
