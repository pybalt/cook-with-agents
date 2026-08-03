import { spawnSync } from "node:child_process";
import { devNull } from "node:os";
import { WorktreeGitCommandError, WorktreeGitTimeoutError } from "./types.js";

export interface GitRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface GitRunner {
  run(args: readonly string[], options: { cwd: string }): GitRunResult;
}

const GIT_TIMEOUT_MS = 120_000;
const LOCK_RETRY_ATTEMPTS = 5;
const LOCK_RETRY_BASE_DELAY_MS = 40;

const LOCK_ERROR_PATTERN =
  /index\.lock|Unable to create .*\.lock|Another git process seems to be running|fatal: .* lock file/i;

function syncSleep(ms: number): void {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
  }
}

function isLockError(stderr: string): boolean {
  return LOCK_ERROR_PATTERN.test(stderr);
}

const NO_HOOKS_ARGS = ["-c", `core.hooksPath=${devNull}`] as const;

function spawnGitOnce(args: readonly string[], cwd: string): GitRunResult & { timedOut: boolean } {
  const result = spawnSync("git", [...NO_HOOKS_ARGS, ...args], {
    cwd,
    encoding: "utf8",
    timeout: GIT_TIMEOUT_MS,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
    },
  });

  const timedOut =
    result.error != null &&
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

export function createProcessGitRunner(): GitRunner {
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

export function runGitOrThrow(
  git: GitRunner,
  cwd: string,
  args: readonly string[],
): GitRunResult {
  const result = git.run(args, { cwd });
  if (result.exitCode !== 0) {
    throw new WorktreeGitCommandError(args.join(" "), result.exitCode, result.stderr);
  }
  return result;
}

export function runGitBestEffort(git: GitRunner, cwd: string, args: readonly string[]): GitRunResult {
  return git.run(args, { cwd });
}
