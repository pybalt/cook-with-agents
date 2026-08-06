import { spawn } from "node:child_process";
import type { PlatformInhibitAdapter, PlatformInhibitAcquireOptions } from "../platform-inhibit.js";
import { createChildSession } from "../platform-inhibit.js";

export function createMacosInhibitAdapter(): PlatformInhibitAdapter {
  return {
    id: "macos",
    acquire(options: PlatformInhibitAcquireOptions) {
      const args = options.display
        ? ["-dims", "-w", String(process.pid)]
        : ["-ims", "-w", String(process.pid)];
      const child = spawn("caffeinate", args, { stdio: ["ignore", "ignore", "ignore"] });
      if (child.pid == null) {
        throw new Error("failed to spawn caffeinate");
      }
      return createChildSession(child);
    },
  };
}
