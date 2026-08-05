import { spawn, spawnSync } from "node:child_process";
import type { PlatformInhibitAdapter, PlatformInhibitAcquireOptions } from "../platform-inhibit.js";
import { createChildSession } from "../platform-inhibit.js";

function hasCommand(command: string, args: string[] = ["--version"]): boolean {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    timeout: 3000,
  });
  return !result.error && result.status === 0;
}

function whatFor(display: boolean): string {
  return display ? "idle:sleep" : "sleep";
}

function shellEscape(value: string): string {
  return value.replace(/'/g, "'\\''");
}

function spawnSystemdInhibit(options: PlatformInhibitAcquireOptions) {
  return spawn(
    "systemd-inhibit",
    [
      `--what=${whatFor(options.display)}`,
      "--who=cook-with-agents",
      `--why=${options.reason || "cook keep-awake"}`,
      "--mode=block",
      "sleep",
      "infinity",
    ],
    { stdio: ["ignore", "ignore", "ignore"] },
  );
}

function buildDbusScript(display: boolean, reason: string): string {
  const escapedReason = shellEscape(reason || "cook keep-awake");
  const screenBlock = display
    ? `
SCREEN_COOKIE=""
cleanup_screen() {
  if [ -n "$SCREEN_COOKIE" ]; then
    dbus-send --session --dest=org.freedesktop.ScreenSaver /org/freedesktop/ScreenSaver org.freedesktop.ScreenSaver.UnInhibit uint32:$SCREEN_COOKIE 2>/dev/null || true
  fi
}
trap cleanup_screen EXIT
SCREEN_COOKIE=$(dbus-send --session --print-reply=literal --dest=org.freedesktop.ScreenSaver /org/freedesktop/ScreenSaver org.freedesktop.ScreenSaver.Inhibit string:"cook-with-agents" string:'${escapedReason}' 2>/dev/null | awk '{print $2}')
if [ -z "$SCREEN_COOKIE" ]; then exit 1; fi
`
    : "";

  return `
set -euo pipefail
${screenBlock}
if ! command -v busctl >/dev/null 2>&1; then exit 1; fi
exec busctl capture --system org.freedesktop.login1 /org/freedesktop/login1 org.freedesktop.login1.Manager Inhibit ssss sleep cook-with-agents '${escapedReason}' block sleep infinity
`;
}

function spawnDbusInhibit(options: PlatformInhibitAcquireOptions) {
  return spawn("bash", ["-c", buildDbusScript(options.display, options.reason)], {
    stdio: ["ignore", "ignore", "ignore"],
  });
}

function assertChild(child: ReturnType<typeof spawn>): void {
  if (child.pid == null) {
    throw new Error("failed to spawn linux keep-awake helper");
  }
}

export function createLinuxInhibitAdapter(): PlatformInhibitAdapter {
  return {
    id: "linux",
    acquire(options: PlatformInhibitAcquireOptions) {
      if (hasCommand("systemd-inhibit")) {
        const child = spawnSystemdInhibit(options);
        assertChild(child);
        return createChildSession(child);
      }

      if (hasCommand("busctl", ["--version"]) || hasCommand("dbus-send", ["--version"])) {
        const child = spawnDbusInhibit(options);
        assertChild(child);
        return createChildSession(child);
      }

      throw new Error("no linux inhibit backend available");
    },
  };
}
