import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderFatalError } from "../agents/errors.js";
import { initSession, loadSession, saveSession } from "../kitchen/state.js";
import { createProcessGitRunner, runGitOrThrow } from "../kitchen/worktrees/index.js";
import { handleParentReviewFixOutcome, runParentReviewFix, } from "../loop/parent-fix.js";
function assert(condition, message) {
    if (!condition) {
        throw new Error(`parent-fix selfcheck failed: ${message}`);
    }
}
function makeConfig(cwd) {
    return {
        chef: { id: "test" },
        cook: { id: "test" },
        cwd,
        kitchenDir: ".kitchen",
        testCommand: "npm test",
        testCommands: ["npm test"],
        platingCourses: [{ kind: "command", command: "npm test" }],
        maxIterations: 5,
        maxFixAttemptsPerSlice: 3,
        maxParallelSteps: 4,
        maxTransportRetries: 3,
        persistExecutorSession: false,
        sessionTtlDays: 15,
        maxSessions: 10,
        apiKey: "test",
    };
}
async function runParentReviewFixSelfcheck() {
    const parentPath = mkdtempSync(join(tmpdir(), "cook-parent-fix-"));
    try {
        const git = createProcessGitRunner();
        runGitOrThrow(git, parentPath, ["init"]);
        runGitOrThrow(git, parentPath, ["config", "user.email", "cook@test"]);
        runGitOrThrow(git, parentPath, ["config", "user.name", "cook"]);
        writeFileSync(join(parentPath, "README.md"), "seed\n");
        runGitOrThrow(git, parentPath, ["add", "README.md"]);
        runGitOrThrow(git, parentPath, ["commit", "-m", "seed"]);
        const config = makeConfig(parentPath);
        const session = initSession(config, "parent fix selfcheck");
        session.parentWorktreePath = parentPath;
        saveSession(config, session);
        let cookCwd = null;
        const cook = {
            async send(_prompt) {
                cookCwd = parentPath;
                writeFileSync(join(parentPath, "fix.txt"), "fixed\n");
                return "applied review fix";
            },
            async cancelActiveRun() { },
            async close() { },
        };
        const outcome = await runParentReviewFix(config, session, cook, "fix review issues");
        assert(outcome.type === "fixed", `expected fixed, got ${outcome.type}`);
        assert(cookCwd === parentPath, "review fix must run on parent worktree path");
        const handle = handleParentReviewFixOutcome(config, session, outcome);
        assert(handle === "continue", "successful parent fix should continue test cycle");
        const fatalSession = initSession(config, "parent fix fatal selfcheck");
        fatalSession.parentWorktreePath = parentPath;
        saveSession(config, fatalSession);
        const fatalCook = {
            async send() {
                throw new ProviderFatalError("parent fix auth revoked");
            },
            async cancelActiveRun() { },
            async close() { },
        };
        const fatalOutcome = await runParentReviewFix(config, fatalSession, fatalCook, "fix review issues");
        assert(fatalOutcome.type === "provider-fatal", `expected provider-fatal, got ${fatalOutcome.type}`);
        const fatalHandle = handleParentReviewFixOutcome(config, fatalSession, fatalOutcome);
        assert(fatalHandle === "stop", "provider-fatal parent fix should stop");
        const reloaded = loadSession(config);
        assert(reloaded?.phase === "failed", "provider-fatal must fail dish, not recovery");
        assert(reloaded?.recovery?.intent !== "fix-on-parent", "provider-fatal must not route fix-on-parent recovery");
    }
    finally {
        rmSync(parentPath, { recursive: true, force: true });
    }
}
await runParentReviewFixSelfcheck();
//# sourceMappingURL=parent-fix.selfcheck.js.map