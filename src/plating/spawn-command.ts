import {
  spawn,
  spawnSync,
  type SpawnSyncOptionsWithStringEncoding,
  type SpawnSyncReturns,
} from "node:child_process";

export const COMMAND_TIMEOUT_MS = 600_000;

export function escapeCmdMeta(value: string): string {
  return value.replace(/%/g, "%%").replace(/!/g, "^^!");
}

function quoteCmdArg(value: string): string {
  return `"${escapeCmdMeta(value).replace(/"/g, '""')}"`;
}

function buildCmdShimArgv(command: string, args: string[]): string[] {
  const segments = [command, ...args].map(quoteCmdArg);
  return ["/d", "/s", "/c", segments.join(" ")];
}

function isTimeoutError(error: Error | undefined): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
}

export function killProcessTree(pid: number | undefined): void {
  if (pid == null || pid <= 0) return;
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
    }
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
    }
  }
}

function finalizeTimedOutResult(
  result: SpawnSyncReturns<string>,
): SpawnSyncReturns<string> {
  if (isTimeoutError(result.error)) {
    killProcessTree(result.pid);
  }
  return result;
}

function runSpawnSync(
  command: string,
  args: string[],
  options: SpawnSyncOptionsWithStringEncoding,
): SpawnSyncReturns<string> {
  const opts = {
    ...options,
    shell: false as const,
    timeout: options.timeout ?? COMMAND_TIMEOUT_MS,
  };
  return finalizeTimedOutResult(spawnSync(command, args, opts));
}

function resolveSpawnCommand(command: string): string {
  if (process.platform === "win32" && command.toLowerCase() === "npm") {
    return process.execPath.replace(/node(?:\.exe)?$/i, "npm.cmd");
  }
  return command;
}

function spawnNpmOnWindows(
  args: string[],
  options: SpawnSyncOptionsWithStringEncoding,
): SpawnSyncReturns<string> {
  const line = `npm ${args.map(quoteCmdArg).join(" ")}`;
  return finalizeTimedOutResult(
    spawnSync(line, {
      ...options,
      shell: true,
      timeout: options.timeout ?? COMMAND_TIMEOUT_MS,
    }),
  );
}

export function spawnCommandSync(
  command: string,
  args: string[],
  options: SpawnSyncOptionsWithStringEncoding,
): SpawnSyncReturns<string> {
  if (process.platform === "win32" && command.toLowerCase() === "npm") {
    return spawnNpmOnWindows(args, options);
  }
  const resolved = resolveSpawnCommand(command);
  const direct = runSpawnSync(resolved, args, options);
  if (process.platform !== "win32" || !direct.error) {
    return direct;
  }
  const code = (direct.error as NodeJS.ErrnoException).code;
  if (code === "ENOENT" || (code === "EINVAL" && /\.(cmd|bat)$/i.test(resolved))) {
    return runSpawnSync("cmd", buildCmdShimArgv(resolved, args), options);
  }
  return direct;
}

export async function spawnCommand(
  command: string,
  args: string[],
  options: SpawnSyncOptionsWithStringEncoding,
): Promise<SpawnSyncReturns<string>> {
  const timeoutMs = options.timeout ?? COMMAND_TIMEOUT_MS;
  const stdio = options.stdio ?? ["ignore", "pipe", "pipe"];

  return new Promise((resolve) => {
    const child = spawn(command, args, {
      ...options,
      shell: false,
      detached: process.platform !== "win32",
      stdio,
    });
    let stdout = "";
    let stderr = "";
    if (child.stdout) {
      child.stdout.on("data", (chunk: Buffer | string) => {
        stdout += String(chunk);
      });
    }
    if (child.stderr) {
      child.stderr.on("data", (chunk: Buffer | string) => {
        stderr += String(chunk);
      });
    }
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child.pid);
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({
        pid: child.pid ?? 0,
        output: [null, stdout, stderr],
        stdout,
        stderr,
        status: null,
        signal: null,
        error,
      });
    });
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      if (timedOut) {
        resolve({
          pid: child.pid ?? 0,
          output: [null, stdout, stderr],
          stdout,
          stderr,
          status: null,
          signal: signal ?? "SIGTERM",
          error: Object.assign(new Error("spawn ETIMEDOUT"), { code: "ETIMEDOUT" }),
        });
        return;
      }
      resolve({
        pid: child.pid ?? 0,
        output: [null, stdout, stderr],
        stdout,
        stderr,
        status,
        signal,
        error: undefined,
      });
    });
  });
}

export async function spawnCommandWithShim(
  command: string,
  args: string[],
  options: SpawnSyncOptionsWithStringEncoding,
): Promise<SpawnSyncReturns<string>> {
  let result = await spawnCommand(command, args, options);
  if (process.platform !== "win32" || !result.error) {
    return result;
  }
  const code = (result.error as NodeJS.ErrnoException).code;
  if (code === "ENOENT" || (code === "EINVAL" && /\.(cmd|bat)$/i.test(command))) {
    result = await spawnCommand("cmd", buildCmdShimArgv(command, args), options);
  }
  return result;
}
