import type { ChildProcess } from "node:child_process";
import { createLinuxInhibitAdapter } from "./platforms/linux-inhibit.js";
import { createMacosInhibitAdapter } from "./platforms/macos-inhibit.js";
import { createWindowsInhibitAdapter } from "./platforms/windows-inhibit.js";

export interface KeepAwakeStatus {
  system: true;
  display: boolean;
  ok: boolean;
  detail?: string;
}

export interface KeepAwakeHandle {
  readonly status: KeepAwakeStatus;
  release(): void;
}

export interface PlatformInhibitAcquireOptions {
  display: boolean;
  reason: string;
}

export interface PlatformInhibitSession {
  release(): void;
}

export interface PlatformInhibitAdapter {
  readonly id: string;
  acquire(options: PlatformInhibitAcquireOptions): PlatformInhibitSession;
}

let adapterOverride: PlatformInhibitAdapter | undefined;

export function setPlatformInhibitAdapterForTests(
  adapter: PlatformInhibitAdapter | undefined,
): void {
  adapterOverride = adapter;
}

export function resolvePlatformInhibitAdapter(
  platform: NodeJS.Platform = process.platform,
): PlatformInhibitAdapter | null {
  if (adapterOverride) return adapterOverride;
  if (platform === "win32") return createWindowsInhibitAdapter();
  if (platform === "linux") return createLinuxInhibitAdapter();
  if (platform === "darwin") return createMacosInhibitAdapter();
  return null;
}

export function createChildSession(
  child: ChildProcess,
  onReleaseExtra?: () => void,
): PlatformInhibitSession {
  let released = false;
  return {
    release(): void {
      if (released) return;
      released = true;
      try {
        onReleaseExtra?.();
      } catch {
      }
      try {
        if (!child.killed) {
          child.kill();
        }
      } catch {
      }
    },
  };
}
