import { acquireKeepAwake, type KeepAwakeHandle, type KeepAwakeStatus } from "./keep-awake.js";

export type { KeepAwakeHandle, KeepAwakeStatus };

export function formatKeepAwakeLogLine(status: KeepAwakeStatus): string {
  return `keep-awake: system=on display=${status.display ? "on" : "off"} ok=${status.ok}${
    status.detail ? ` ${status.detail}` : ""
  }`;
}

export function startKeepAwakeForCommand(options: {
  allowDisplaySleep?: boolean;
  reason: string;
  log?: (line: string) => void;
}): KeepAwakeHandle {
  const display = options.allowDisplaySleep === true ? false : true;
  const handle = acquireKeepAwake({
    display,
    reason: options.reason,
  });
  const line = formatKeepAwakeLogLine(handle.status);
  const log = options.log ?? ((message: string) => {
    process.stdout.write(`${message}\n`);
  });
  log(line);
  return handle;
}
