import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { assertSafeSessionId, isSafeSessionId, listSessions, pathFor, pruneSessions, sessionDir, dishesRoot, harnessRelativePath, writeCurrentSessionId, } from "./kitchen/state.js";
function assert(condition, message) {
    if (!condition) {
        throw new Error(`state selfcheck failed: ${message}`);
    }
}
function assertThrows(fn, label) {
    try {
        fn();
        throw new Error(`state selfcheck failed: expected throw for ${label}`);
    }
    catch (err) {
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
const testConfig = {
    chef: { id: "test" },
    cook: { id: "test" },
    cwd: process.cwd(),
    kitchenDir: ".kitchen",
    testCommand: "true",
    testCommands: ["true"],
    maxIterations: 1,
    maxFixAttemptsPerSlice: 1,
    persistExecutorSession: true,
    sessionTtlDays: 15,
    maxSessions: 10,
    apiKey: "test",
};
function touchSession(config, sessionId, mtimeMs) {
    const dir = sessionDir(config, sessionId);
    mkdirSync(dir, { recursive: true });
    const marker = join(dir, "session.json");
    writeFileSync(marker, "{}");
    const mtime = new Date(mtimeMs);
    utimesSync(dir, mtime, mtime);
    utimesSync(marker, mtime, mtime);
}
function makePruneConfig(maxSessions) {
    const cwd = mkdtempSync(join(tmpdir(), "grill-prune-selfcheck-"));
    return {
        ...testConfig,
        cwd,
        kitchenDir: ".kitchen-selfcheck",
        maxSessions,
        sessionTtlDays: 15,
    };
}
function runPruneSelfcheck() {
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
        }
        finally {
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
        }
        finally {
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
        }
        finally {
            rmSync(resolve(config.cwd, config.kitchenDir), { recursive: true, force: true });
            rmSync(config.cwd, { recursive: true, force: true });
        }
    }
}
function runStateSelfcheck() {
    assert(isSafeSessionId(SAFE_ID), `safe id should be accepted: ${SAFE_ID}`);
    for (const bad of ["../evil", "foo/bar", ".."]) {
        assert(!isSafeSessionId(bad), `unsafe id should be rejected: ${JSON.stringify(bad)}`);
        assertThrows(() => assertSafeSessionId(bad), `assertSafeSessionId(${JSON.stringify(bad)})`);
    }
    const root = resolve(dishesRoot(testConfig));
    const dir = resolve(sessionDir(testConfig, SAFE_ID));
    assert(relative(root, dir) === SAFE_ID, `sessionDir should resolve under dishes root, got ${relative(root, dir)}`);
    assertThrows(() => pathFor(testConfig, SAFE_ID, "../escape.txt"), 'pathFor name "../escape.txt"');
    assert(harnessRelativePath(testConfig, SAFE_ID, "PLAN.md") ===
        `.kitchen/dishes/${SAFE_ID}/PLAN.md`, "harnessRelativePath should use dishes layout");
    runPruneSelfcheck();
}
runStateSelfcheck();
//# sourceMappingURL=state.selfcheck.js.map