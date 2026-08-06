import { spawn, spawnSync } from "node:child_process";
import type { PlatformInhibitAdapter, PlatformInhibitAcquireOptions } from "../platform-inhibit.js";
import { createChildSession } from "../platform-inhibit.js";

const ES_CONTINUOUS = 0x80000000;
const ES_SYSTEM_REQUIRED = 0x00000001;
const ES_DISPLAY_REQUIRED = 0x00000002;

function flagsFor(display: boolean): number {
  return display
    ? ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED
    : ES_CONTINUOUS | ES_SYSTEM_REQUIRED;
}

function formatFlagsForPowerShell(flags: number): string {
  return String(flags >>> 0);
}

function buildSetScript(flags: number): string {
  return [
    `$ErrorActionPreference = 'Stop'`,
    `Add-Type -TypeDefinition @"`,
    `using System;`,
    `using System.Runtime.InteropServices;`,
    `public static class CookKeepAwake {`,
    `  [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);`,
    `}`,
    `"@`,
    `$result = [CookKeepAwake]::SetThreadExecutionState([uint32]${formatFlagsForPowerShell(flags)})`,
    `if ($result -eq 0) { exit 1 }`,
  ].join("\n");
}

function buildHoldScript(flags: number): string {
  return [
    buildSetScript(flags),
    `$clear = [uint32]${formatFlagsForPowerShell(ES_CONTINUOUS)}`,
    `try {`,
    `  while ($true) {`,
    `    Start-Sleep -Seconds 30`,
    `    [void][CookKeepAwake]::SetThreadExecutionState([uint32]${formatFlagsForPowerShell(flags)})`,
    `  }`,
    `} finally {`,
    `  [void][CookKeepAwake]::SetThreadExecutionState($clear)`,
    `}`,
  ].join("\n");
}

function buildClearScript(): string {
  return [
    `$ErrorActionPreference = 'Stop'`,
    `Add-Type -TypeDefinition @"`,
    `using System;`,
    `using System.Runtime.InteropServices;`,
    `public static class CookKeepAwake {`,
    `  [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);`,
    `}`,
    `"@`,
    `[void][CookKeepAwake]::SetThreadExecutionState([uint32]${formatFlagsForPowerShell(ES_CONTINUOUS)})`,
  ].join("\n");
}

function runPowerShell(script: string): { ok: boolean; detail?: string } {
  const result = spawnSync(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
    { encoding: "utf8", timeout: 10_000, windowsHide: true },
  );
  if (result.error) {
    return { ok: false, detail: result.error.message };
  }
  if (result.status !== 0) {
    const stderr = (result.stderr ?? "").trim();
    return { ok: false, detail: stderr || `powershell exited with code ${result.status}` };
  }
  return { ok: true };
}

export function createWindowsInhibitAdapter(): PlatformInhibitAdapter {
  return {
    id: "windows",
    acquire(options: PlatformInhibitAcquireOptions) {
      const flags = flagsFor(options.display);
      const probe = runPowerShell(buildSetScript(flags));
      if (!probe.ok) {
        runPowerShell(buildClearScript());
        throw new Error(probe.detail ?? "SetThreadExecutionState failed");
      }
      const cleared = runPowerShell(buildClearScript());
      if (!cleared.ok) {
        throw new Error(cleared.detail ?? "failed to clear SetThreadExecutionState after probe");
      }

      const child = spawn(
        "powershell",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", buildHoldScript(flags)],
        { stdio: ["ignore", "ignore", "ignore"], windowsHide: true },
      );
      if (child.pid == null) {
        throw new Error("failed to spawn powershell keep-awake helper");
      }

      let failed = false;
      child.once("error", () => {
        failed = true;
      });
      child.once("exit", (code) => {
        if (code !== null && code !== 0) {
          failed = true;
        }
      });

      return createChildSession(child, () => {
        if (!failed) {
          runPowerShell(buildClearScript());
        }
      });
    },
  };
}
