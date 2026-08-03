import { spawnSync } from "node:child_process";
import { WorktreeGitCommandError, WorktreeGitTimeoutError } from "./types.js";
const GIT_TIMEOUT_MS = 120_000;
const LOCK_RETRY_ATTEMPTS = 5;
const LOCK_RETRY_BASE_DELAY_MS = 40;
const LOCK_ERROR_PATTERN = /index\.lock|Unable to create .*\.lock|Another git process seems to be running|fatal: .* lock file/i;
function syncSleep(ms) {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
    }
}
function isLockError(stderr) {
    return LOCK_ERROR_PATTERN.test(stderr);
}
function spawnGitOnce(args, cwd) {
    const result = spawnSync("git", [...args], {
        cwd,
        encoding: "utf8",
        timeout: GIT_TIMEOUT_MS,
        env: {
            ...process.env,
            GIT_TERMINAL_PROMPT: "0",
        },
    });
    const timedOut = result.error != null &&
        ("code" in result.error ? result.error.code === "ETIMEDOUT" : false);
    return {
        exitCode: timedOut ? 124 : (result.status ?? 1),
        stdout: result.stdout ?? "",
        stderr: timedOut
            ? `git command timed out after ${GIT_TIMEOUT_MS}ms`
            : (result.stderr ?? ""),
        timedOut,
    };
}
export function createProcessGitRunner() {
    return {
        run(args, { cwd }) {
            const command = args.join(" ");
            for (let attempt = 0; attempt < LOCK_RETRY_ATTEMPTS; attempt++) {
                const result = spawnGitOnce(args, cwd);
                if (result.timedOut) {
                    throw new WorktreeGitTimeoutError(command, GIT_TIMEOUT_MS);
                }
                if (result.exitCode === 0 || !isLockError(result.stderr)) {
                    return {
                        exitCode: result.exitCode,
                        stdout: result.stdout,
                        stderr: result.stderr,
                    };
                }
                syncSleep(LOCK_RETRY_BASE_DELAY_MS * (attempt + 1));
            }
            const last = spawnGitOnce(args, cwd);
            if (last.timedOut) {
                throw new WorktreeGitTimeoutError(command, GIT_TIMEOUT_MS);
            }
            return {
                exitCode: last.exitCode,
                stdout: last.stdout,
                stderr: last.stderr,
            };
        },
    };
}
export function runGitOrThrow(git, cwd, args) {
    const result = git.run(args, { cwd });
    if (result.exitCode !== 0) {
        throw new WorktreeGitCommandError(args.join(" "), result.exitCode, result.stderr);
    }
    return result;
}
export function runGitBestEffort(git, cwd, args) {
    return git.run(args, { cwd });
}
//# sourceMappingURL=git-runner.js.map