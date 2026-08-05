import { spawn } from "node:child_process";
import type { GrillRunOptions } from "../types/types.js";
import { startUiServer } from "../ui/server.js";

export const DEFAULT_UI_PORT = 4200;

const MAX_PORT_ATTEMPTS = 20;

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
  const handle = await startUiServer(config, requestedPort, MAX_PORT_ATTEMPTS);
  console.log(`Kitchen Pass dashboard watching ${config.cwd}`);
  console.log(`Serving at ${handle.url} — Ctrl+C to stop`);
  if (config.uiOpen !== false) {
    openBrowser(handle.url);
  }

  await new Promise<void>((resolvePromise) => {
    const onSignal = (): void => {
      handle.close();
      resolvePromise();
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
  });
  return 0;
}
