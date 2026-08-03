import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderFatalError } from "../agents/errors.js";
import { initSession } from "../kitchen/state.js";
import { createChefMergeAuditPorts } from "../loop/merge-audit.js";
import { parseMergeVerdict } from "../loop/merge-audit-stub.js";
function assert(condition, message) {
    if (!condition) {
        throw new Error(`merge-audit-verdict selfcheck failed: ${message}`);
    }
}
function baseConfig(cwd) {
    return {
        chef: { id: "mock-chef" },
        cook: { id: "mock-cook" },
        cwd,
        kitchenDir: ".kitchen-merge-audit",
        testCommand: "true",
        testCommands: ["true"],
        platingCourses: [{ kind: "command", command: "true" }],
        maxIterations: 1,
        maxFixAttemptsPerSlice: 1,
        maxParallelSteps: 1,
        maxTransportRetries: 3,
        persistExecutorSession: false,
        sessionTtlDays: 7,
        maxSessions: 10,
        apiKey: "",
    };
}
function runMergeAuditVerdictSelfcheck() {
    assert(parseMergeVerdict("noise\nMERGE: pass") === "PASS", "last line should win (case insensitive)");
    assert(parseMergeVerdict("MERGE: FIX\nmore\nMERGE: PASS") === "PASS", "last MERGE line is authoritative");
    assert(parseMergeVerdict("MERGE: rollback_rank") === "ROLLBACK_RANK", "rollback token should parse");
    assert(parseMergeVerdict("no verdict here") === null, "missing verdict must not parse as PASS");
    assert(parseMergeVerdict("MERGE: MAYBE") === null, "unknown token must not parse as PASS");
}
async function runMergeAuditFatalSelfcheck() {
    const cwd = mkdtempSync(join(tmpdir(), "cook-merge-audit-fatal-"));
    try {
        const config = baseConfig(cwd);
        const session = initSession(config, "merge audit fatal selfcheck");
        const ports = createChefMergeAuditPorts(config, config, session, async () => {
            throw new ProviderFatalError("chef audit auth revoked");
        });
        let thrown;
        try {
            await ports.runChildMergeAudit("step-a");
        }
        catch (err) {
            thrown = err;
        }
        assert(thrown instanceof ProviderFatalError, "merge audit must propagate ProviderFatalError");
        assert(session.phase !== "recovery", "provider-fatal merge audit must not enter recovery as transport exhaustion");
    }
    finally {
        rmSync(cwd, { recursive: true, force: true });
    }
}
runMergeAuditVerdictSelfcheck();
await runMergeAuditFatalSelfcheck();
console.log("merge-audit-verdict selfcheck passed");
//# sourceMappingURL=merge-audit-verdict.selfcheck.js.map