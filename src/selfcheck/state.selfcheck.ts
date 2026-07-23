import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import type { GrillConfig, SessionState } from "../types/types.js";
import {
  assertSafeSessionId,
  isSafeSessionId,
  listSessions,
  loadSession,
  pathFor,
  pruneSessions,
  saveSession,
  sessionDir,
  dishesRoot,
  harnessRelativePath,
  writeCurrentSessionId,
} from "../kitchen/state.js";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`state selfcheck failed: ${message}`);
  }
}

function assertThrows(fn: () => void, label: string): void {
  try {
    fn();
    throw new Error(`state selfcheck failed: expected throw for ${label}`);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("state selfcheck failed:")) {
      throw err;
    }
  }
}

const SAFE_ID = "20260722T214951Z-e760";
const PROTECTED_ID = "20260101T000000Z-aaaa";
const OLD_ID = "20260101T000001Z-bbbb";
const CURRENT_ID = "20260101T000002Z-cccc";

const DAY_MS = 24 * 60 * 60 * 1000;

const testConfig: GrillConfig = {
  chef: { id: "test" },
  cook: { id: "test" },
  cwd: process.cwd(),
  kitchenDir: ".kitchen",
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

function touchSession(config: GrillConfig, sessionId: string, mtimeMs: number): void {
  const dir = sessionDir(config, sessionId);
  mkdirSync(dir, { recursive: true });
  const marker = join(dir, "session.json");
  writeFileSync(marker, "{}");
  const mtime = new Date(mtimeMs);
  utimesSync(dir, mtime, mtime);
  utimesSync(marker, mtime, mtime);
}

function makePruneConfig(maxSessions: number): GrillConfig {
  const cwd = mkdtempSync(join(tmpdir(), "grill-prune-selfcheck-"));
  return {
    ...testConfig,
    cwd,
    kitchenDir: ".kitchen-selfcheck",
    maxSessions,
    sessionTtlDays: 15,
  };
}

function runPruneSelfcheck(): void {
  const oldMtime = Date.now() - 30 * DAY_MS;
  const recentMtime = Date.now();

  {
    const config = makePruneConfig(10);
    try {
      touchSession(config, OLD_ID, oldMtime);
      touchSession(config, PROTECTED_ID, oldMtime);
      pruneSessions(config, PROTECTED_ID);
      assert(existsSync(sessionDir(config, PROTECTED_ID)), "protectId session should remain");
      assert(!existsSync(sessionDir(config, OLD_ID)), "expired unprotected session should be pruned");
    } finally {
      rmSync(resolve(config.cwd, config.kitchenDir), { recursive: true, force: true });
      rmSync(config.cwd, { recursive: true, force: true });
    }
  }

  {
    const config = makePruneConfig(10);
    try {
      touchSession(config, OLD_ID, oldMtime);
      touchSession(config, CURRENT_ID, oldMtime);
      writeCurrentSessionId(config, CURRENT_ID);
      pruneSessions(config);
      assert(existsSync(sessionDir(config, CURRENT_ID)), "CURRENT session should remain without protectId");
      assert(!existsSync(sessionDir(config, OLD_ID)), "expired session should be pruned when CURRENT is set");
    } finally {
      rmSync(resolve(config.cwd, config.kitchenDir), { recursive: true, force: true });
      rmSync(config.cwd, { recursive: true, force: true });
    }
  }

  {
    const config = makePruneConfig(1);
    try {
      touchSession(config, OLD_ID, oldMtime);
      touchSession(config, PROTECTED_ID, recentMtime);
      const deleted = pruneSessions(config, PROTECTED_ID);
      assert(deleted.includes(OLD_ID), "over-limit prune should delete oldest unprotected session");
      assert(!deleted.includes(PROTECTED_ID), "over-limit prune should keep protected session");
      assert(existsSync(sessionDir(config, PROTECTED_ID)), "protected session directory should remain");
      assert(!existsSync(sessionDir(config, OLD_ID)), "older unprotected session directory should be removed");
      assert(listSessions(config).length === 1, "only protected session should remain");
    } finally {
      rmSync(resolve(config.cwd, config.kitchenDir), { recursive: true, force: true });
      rmSync(config.cwd, { recursive: true, force: true });
    }
  }
}

function runStateSelfcheck(): void {
  assert(isSafeSessionId(SAFE_ID), `safe id should be accepted: ${SAFE_ID}`);

  for (const bad of ["../evil", "foo/bar", ".."]) {
    assert(!isSafeSessionId(bad), `unsafe id should be rejected: ${JSON.stringify(bad)}`);
    assertThrows(() => assertSafeSessionId(bad), `assertSafeSessionId(${JSON.stringify(bad)})`);
  }

  const root = resolve(dishesRoot(testConfig));
  const dir = resolve(sessionDir(testConfig, SAFE_ID));
  assert(
    relative(root, dir) === SAFE_ID,
    `sessionDir should resolve under dishes root, got ${relative(root, dir)}`,
  );

  assertThrows(
    () => pathFor(testConfig, SAFE_ID, "../escape.txt"),
    'pathFor name "../escape.txt"',
  );

  assert(
    harnessRelativePath(testConfig, SAFE_ID, "PLAN.md") ===
      `.kitchen/dishes/${SAFE_ID}/PLAN.md`,
    "harnessRelativePath should use dishes layout",
  );

  const legacySessionDir = mkdtempSync(join(tmpdir(), "grill-legacy-session-"));
  try {
    const legacyConfig: GrillConfig = {
      ...testConfig,
      cwd: legacySessionDir,
      kitchenDir: ".kitchen-legacy",
    };
    const legacyState: SessionState = {
      sessionId: SAFE_ID,
      spec: "legacy spec",
      phase: "plan",
      iteration: 0,
      sliceIndex: 0,
      fixAttempts: 0,
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    mkdirSync(sessionDir(legacyConfig, SAFE_ID), { recursive: true });
    writeFileSync(
      pathFor(legacyConfig, SAFE_ID, "session.json"),
      JSON.stringify(legacyState),
    );
    writeCurrentSessionId(legacyConfig, SAFE_ID);
    const loaded = loadSession(legacyConfig);
    assert(loaded !== null, "legacy session should load");
    const session = loaded!;
    assert(session.parentWorktreePath === undefined, "legacy session parentWorktreePath should be absent");
    assert(session.childWorktreePaths === undefined, "legacy session childWorktreePaths should be absent");
    assert(session.currentRankId === undefined, "legacy session currentRankId should be absent");
    assert(session.mergeAuditNotes === undefined, "legacy session mergeAuditNotes should be absent");
    assert(session.recoveryNotes === undefined, "legacy session recoveryNotes should be absent");
    assert(session.serviceSummaryPath === undefined, "legacy session serviceSummaryPath should be absent");

    const extendedState: SessionState = {
      ...legacyState,
      parentWorktreePath: ".kitchen/dishes/x/trees/parent",
      childWorktreePaths: { types: ".kitchen/dishes/x/trees/step-types" },
      currentRankId: "rank-1",
      mergeAuditNotes: "child audit passed",
      recoveryNotes: "replan after plate fail",
      serviceSummaryPath: ".kitchen/dishes/x/SUMMARY.md",
      sourceCheckoutPath: "/tmp/source-checkout",
    };
    saveSession(legacyConfig, extendedState);
    const persisted = JSON.parse(
      readFileSync(pathFor(legacyConfig, SAFE_ID, "session.json"), "utf8"),
    ) as SessionState;
    assert(
      persisted.parentWorktreePath === extendedState.parentWorktreePath,
      "extended session should persist parentWorktreePath",
    );
    assert(
      persisted.childWorktreePaths?.types === ".kitchen/dishes/x/trees/step-types",
      "extended session should persist childWorktreePaths",
    );
    assert(persisted.currentRankId === "rank-1", "extended session should persist currentRankId");
    assert(
      persisted.mergeAuditNotes === "child audit passed",
      "extended session should persist mergeAuditNotes",
    );
    assert(
      persisted.recoveryNotes === "replan after plate fail",
      "extended session should persist recoveryNotes",
    );
    assert(
      persisted.serviceSummaryPath === ".kitchen/dishes/x/SUMMARY.md",
      "extended session should persist serviceSummaryPath",
    );
    assert(
      persisted.sourceCheckoutPath === "/tmp/source-checkout",
      "extended session should persist sourceCheckoutPath",
    );
  } finally {
    rmSync(legacySessionDir, { recursive: true, force: true });
  }

  runPruneSelfcheck();
}

runStateSelfcheck();
