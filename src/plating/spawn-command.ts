import {
  spawnSync,
  type SpawnSyncOptionsWithStringEncoding,
  type SpawnSyncReturns,
} from "node:child_process";

export const COMMAND_TIMEOUT_MS = 600_000;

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
  let result = spawnSync(command, args, opts);
  if (process.platform !== "win32" || !result.error) {
    return result;
  }
  const code = (result.error as NodeJS.ErrnoException).code;
  if (code === "ENOENT" || (code === "EINVAL" && /\.(cmd|bat)$/i.test(command))) {
    return spawnSync("cmd", ["/c", command, ...args], opts);
  }
  return result;
}
