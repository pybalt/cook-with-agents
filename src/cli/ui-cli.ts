import { spawn } from "node:child_process";
import type { GrillRunOptions } from "../types/types.js";
import { installSignalHandlers } from "../loop/signal-shutdown.js";
import { startKeepAwakeForCommand } from "../os/keep-awake-lifecycle.js";
import { startUiServer } from "../ui/server.js";

export const DEFAULT_UI_PORT = 4200;

const MAX_PORT_ATTEMPTS = 20;
const SIGNAL_EXIT_CODE = 130;

function openBrowser(url: string): void {
  try {
    if (process.platform === "win32") {
      spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
      return;
    }
    const opener = process.platform === "darwin" ? "open" : "xdg-open";
    spawn(opener, [url], { detached: true, stdio: "ignore" }).unref();
  } catch {
  }
}

export async function runUiCommand(config: GrillRunOptions): Promise<number> {
  const requestedPort = config.uiPort ?? DEFAULT_UI_PORT;
  const keepAwake = startKeepAwakeForCommand({
    allowDisplaySleep: config.allowDisplaySleep,
    reason: "cook ui",
  });
  try {
    const handle = await startUiServer(
      config,
      requestedPort,
      MAX_PORT_ATTEMPTS,
      () => keepAwake.status,
    );
    console.log(`Kitchen Pass dashboard watching ${config.cwd}`);
    console.log(`Serving at ${handle.url} — Ctrl+C to stop`);
    if (config.uiOpen !== false) {
      openBrowser(handle.url);
    }

    let resolveShutdown!: () => void;
    const shutdownDone = new Promise<void>((resolvePromise) => {
      resolveShutdown = resolvePromise;
    });

    const removeSignalHandlers = installSignalHandlers({
      onForceExit: () => {
        keepAwake.release();
        handle.close();
        process.exit(SIGNAL_EXIT_CODE);
      },
      onGracefulShutdown: async () => {
        keepAwake.release();
        handle.close();
        resolveShutdown();
      },
    });

    try {
      await shutdownDone;
    } finally {
      removeSignalHandlers();
    }
  } finally {
    keepAwake.release();
  }
  process.exit(SIGNAL_EXIT_CODE);
}
