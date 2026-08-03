import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { clearCurrentProbeId, initProbe, listProbeSummaries, listProbes, loadProbe, loadProbeById, logProbe, probeDir, probeHarnessRelativePath, probePathFor, probesRoot, pruneProbes, readCurrentProbeId, resolveProbeId, saveProbe, writeCurrentProbeId, } from "../probe/probe-state.js";
import { assertSafeSessionId, isSafeSessionId, readCurrentSessionId, saveSession, } from "../kitchen/state.js";
function assert(condition, message) {
    if (!condition) {
        throw new Error(`probe-state selfcheck failed: ${message}`);
    }
}
function assertThrows(fn, label) {
    try {
        fn();
        throw new Error(`probe-state selfcheck failed: expected throw for ${label}`);
    }
    catch (err) {
        if (err instanceof Error && err.message.startsWith("probe-state selfcheck failed:")) {
            throw err;
        }
    }
}
const SAFE_ID = "20260722T214951Z-e760";
const PROTECTED_ID = "20260101T000000Z-aaaa";
const OLD_ID = "20260101T000001Z-bbbb";
const CURRENT_ID = "20260101T000002Z-cccc";
const DISH_CURRENT_ID = "20260101T000003Z-dddd";
const DAY_MS = 24 * 60 * 60 * 1000;
const testConfig = {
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
    apiKey: "secret-api-key-value",
};
function touchProbe(config, probeId, mtimeMs) {
    const dir = probeDir(config, probeId);
    mkdirSync(dir, { recursive: true });
    const marker = join(dir, "session.json");
    writeFileSync(marker, "{}");
    const mtime = new Date(mtimeMs);
    utimesSync(dir, mtime, mtime);
    utimesSync(marker, mtime, mtime);
}
function makePruneConfig(maxSessions) {
    const cwd = mkdtempSync(join(tmpdir(), "grill-probe-prune-selfcheck-"));
    return {
        ...testConfig,
        cwd,
        kitchenDir: ".kitchen-probe-selfcheck",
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
            touchProbe(config, OLD_ID, oldMtime);
            touchProbe(config, PROTECTED_ID, oldMtime);
            pruneProbes(config, PROTECTED_ID);
            assert(existsSync(probeDir(config, PROTECTED_ID)), "protectId probe should remain");
            assert(!existsSync(probeDir(config, OLD_ID)), "expired unprotected probe should be pruned");
        }
        finally {
            rmSync(resolve(config.cwd, config.kitchenDir), { recursive: true, force: true });
            rmSync(config.cwd, { recursive: true, force: true });
        }
    }
    {
        const config = makePruneConfig(10);
        try {
            touchProbe(config, OLD_ID, oldMtime);
            touchProbe(config, CURRENT_ID, oldMtime);
            writeCurrentProbeId(config, CURRENT_ID);
            pruneProbes(config);
            assert(existsSync(probeDir(config, CURRENT_ID)), "CURRENT_PROBE probe should remain without protectId");
            assert(!existsSync(probeDir(config, OLD_ID)), "expired probe should be pruned when CURRENT_PROBE is set");
        }
        finally {
            rmSync(resolve(config.cwd, config.kitchenDir), { recursive: true, force: true });
            rmSync(config.cwd, { recursive: true, force: true });
        }
    }
    {
        const config = makePruneConfig(1);
        try {
            touchProbe(config, OLD_ID, oldMtime);
            touchProbe(config, PROTECTED_ID, recentMtime);
            const deleted = pruneProbes(config, PROTECTED_ID);
            assert(deleted.includes(OLD_ID), "over-limit prune should delete oldest unprotected probe");
            assert(!deleted.includes(PROTECTED_ID), "over-limit prune should keep protected probe");
            assert(existsSync(probeDir(config, PROTECTED_ID)), "protected probe directory should remain");
            assert(!existsSync(probeDir(config, OLD_ID)), "older unprotected probe directory should be removed");
            assert(listProbes(config).length === 1, "only protected probe should remain");
        }
        finally {
            rmSync(resolve(config.cwd, config.kitchenDir), { recursive: true, force: true });
            rmSync(config.cwd, { recursive: true, force: true });
        }
    }
}
function runPointerIsolationSelfcheck() {
    const cwd = mkdtempSync(join(tmpdir(), "grill-probe-pointer-selfcheck-"));
    const config = {
        ...testConfig,
        cwd,
        kitchenDir: ".kitchen-pointer-selfcheck",
    };
    try {
        const dishState = {
            sessionId: DISH_CURRENT_ID,
            spec: "dish spec",
            phase: "plan",
            iteration: 0,
            sliceIndex: 0,
            fixAttempts: 0,
            startedAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
        };
        saveSession(config, dishState);
        assert(readCurrentSessionId(config) === DISH_CURRENT_ID, "saveSession should set CURRENT");
        assert(readCurrentProbeId(config) === null, "saveSession must not set CURRENT_PROBE");
        const probe = initProbe(config, "probe brief");
        assert(readCurrentProbeId(config) === probe.probeId, "initProbe should set CURRENT_PROBE");
        assert(readCurrentSessionId(config) === DISH_CURRENT_ID, "initProbe must not change CURRENT");
        clearCurrentProbeId(config);
        assert(readCurrentProbeId(config) === null, "clearCurrentProbeId should clear CURRENT_PROBE");
        assert(readCurrentSessionId(config) === DISH_CURRENT_ID, "clearCurrentProbeId must not change CURRENT");
    }
    finally {
        rmSync(resolve(cwd, config.kitchenDir), { recursive: true, force: true });
        rmSync(cwd, { recursive: true, force: true });
    }
}
function runInitAndLoadSelfcheck() {
    const cwd = mkdtempSync(join(tmpdir(), "grill-probe-init-selfcheck-"));
    const config = {
        ...testConfig,
        cwd,
        kitchenDir: ".kitchen-init-selfcheck",
    };
    try {
        const probe = initProbe(config, "investigate auth flow");
        assert(isSafeSessionId(probe.probeId), "initProbe should assign a safe probe id");
        assert(probe.phase === "plan-angles", "initProbe should start at plan-angles");
        assert(existsSync(probePathFor(config, probe.probeId, "BRIEF.md")), "initProbe should write BRIEF.md");
        assert(existsSync(probePathFor(config, probe.probeId, "findings")), "initProbe should create findings/");
        assert(existsSync(probePathFor(config, probe.probeId, "patches")), "initProbe should create patches/");
        assert(existsSync(probePathFor(config, probe.probeId, "session.json")), "initProbe should write session.json");
        const briefContent = readFileSync(probePathFor(config, probe.probeId, "BRIEF.md"), "utf8");
        assert(briefContent.includes("investigate auth flow"), "BRIEF.md should contain the brief");
        const loaded = loadProbe(config);
        assert(loaded !== null, "loadProbe should load CURRENT_PROBE");
        assert(loaded.probeId === probe.probeId, "loadProbe should return the current probe");
        assert(loadProbeById(config, probe.probeId)?.brief === "investigate auth flow", "loadProbeById should load by id");
        assert(resolveProbeId(config) === probe.probeId, "resolveProbeId without arg should return CURRENT_PROBE");
        assert(resolveProbeId(config, probe.probeId) === probe.probeId, "resolveProbeId with arg should return the given id");
        const summaries = listProbeSummaries(config);
        assert(summaries.length === 1, "listProbeSummaries should list one probe");
        assert(summaries[0].isCurrent, "listProbeSummaries should mark current probe");
        assert(summaries[0].brief === "investigate auth flow", "listProbeSummaries should include brief");
        probe.phase = "forage";
        saveProbe(config, probe);
        const reloaded = loadProbeById(config, probe.probeId);
        assert(reloaded?.phase === "forage", "saveProbe should persist phase updates");
        assert(readCurrentSessionId(config) === null, "saveProbe must not set CURRENT when no dish was saved");
    }
    finally {
        rmSync(resolve(cwd, config.kitchenDir), { recursive: true, force: true });
        rmSync(cwd, { recursive: true, force: true });
    }
}
function runLogProbeSelfcheck() {
    const cwd = mkdtempSync(join(tmpdir(), "grill-probe-log-selfcheck-"));
    const config = {
        ...testConfig,
        cwd,
        kitchenDir: ".kitchen-log-selfcheck",
        apiKey: "secret-api-key-value",
    };
    try {
        const probe = initProbe(config, "log test");
        logProbe(config, probe, "started with secret-api-key-value");
        const logPath = probePathFor(config, probe.probeId, "run.log");
        assert(existsSync(logPath), "logProbe should create run.log");
        const content = readFileSync(logPath, "utf8");
        assert(content.includes("[cook "), "logProbe should use formatLogLine");
        assert(!content.includes("secret-api-key-value"), "logProbe should redact secrets");
        assert(content.includes("[REDACTED]"), "logProbe should write redacted secret marker");
    }
    finally {
        rmSync(resolve(cwd, config.kitchenDir), { recursive: true, force: true });
        rmSync(cwd, { recursive: true, force: true });
    }
}
function runSourceConstraintsSelfcheck() {
    const source = readFileSync(resolve(process.cwd(), "src/probe/probe-state.ts"), "utf8");
    assert(!source.includes("src/loop/"), "probe-state.ts must not import from src/loop/");
    assert(!source.includes("../loop/"), "probe-state.ts must not import from loop/");
}
function runProbeStateSelfcheck() {
    assert(isSafeSessionId(SAFE_ID), `safe id should be accepted: ${SAFE_ID}`);
    for (const bad of ["../evil", "foo/bar", ".."]) {
        assert(!isSafeSessionId(bad), `unsafe id should be rejected: ${JSON.stringify(bad)}`);
        assertThrows(() => assertSafeSessionId(bad), `assertSafeSessionId(${JSON.stringify(bad)})`);
        assertThrows(() => probeDir(testConfig, bad), `probeDir(${JSON.stringify(bad)})`);
    }
    const root = resolve(probesRoot(testConfig));
    const dir = resolve(probeDir(testConfig, SAFE_ID));
    assert(relative(root, dir) === SAFE_ID, `probeDir should resolve under probes root, got ${relative(root, dir)}`);
    assertThrows(() => probePathFor(testConfig, SAFE_ID, "../escape.txt"), 'probePathFor name "../escape.txt"');
    assert(probeHarnessRelativePath(testConfig, SAFE_ID, "BRIEF.md") ===
        `.kitchen/probes/${SAFE_ID}/BRIEF.md`, "probeHarnessRelativePath should use probes layout");
    runSourceConstraintsSelfcheck();
    runInitAndLoadSelfcheck();
    runPointerIsolationSelfcheck();
    runLogProbeSelfcheck();
    runPruneSelfcheck();
}
runProbeStateSelfcheck();
//# sourceMappingURL=probe-state.selfcheck.js.map