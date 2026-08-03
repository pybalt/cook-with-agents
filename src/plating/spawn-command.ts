import {
  spawnSync,
  type SpawnSyncOptionsWithStringEncoding,
  type SpawnSyncReturns,
} from "node:child_process";

export const COMMAND_TIMEOUT_MS = 600_000;

function quoteCmdArg(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function buildCmdShimCommandLine(command: string, args: string[]): string {
  return `"${[command, ...args].map(quoteCmdArg).join(" ")}"`;
}

function isTimeoutError(error: Error | undefined): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
}

function killProcessTree(pid: number): void {
  try {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
  } catch {
  }
}

export function spawnCommandSync(
  command: string,
  args: string[],
  options: SpawnSyncOptionsWithStringEncoding,
): SpawnSyncReturns<string> {
  const opts = {
    ...options,
    shell: false as const,
    timeout: options.timeout ?? COMMAND_TIMEOUT_MS,
  };
  const result = spawnSync(command, args, opts);
  if (process.platform !== "win32" || !result.error) {
    return result;
  }
  const code = (result.error as NodeJS.ErrnoException).code;
  if (code === "ENOENT" || (code === "EINVAL" && /\.(cmd|bat)$/i.test(command))) {
    const shimResult = spawnSync(
      "cmd",
      ["/d", "/s", "/c", buildCmdShimCommandLine(command, args)],
      { ...opts, windowsVerbatimArguments: true },
    );
    if (isTimeoutError(shimResult.error)) {
      killProcessTree(shimResult.pid);
    }
    return shimResult;
  }
  return result;
}
