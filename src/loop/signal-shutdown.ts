export type SignalHandlerState = "idle" | "shutting-down";

export type SignalHandlerAction = "graceful-shutdown" | "force-exit";

export function nextSignalAction(
  state: SignalHandlerState,
): { state: SignalHandlerState; action: SignalHandlerAction } {
  if (state === "idle") {
    return { state: "shutting-down", action: "graceful-shutdown" };
  }
  return { state: "shutting-down", action: "force-exit" };
}

export interface SignalShutdownCallbacks {
  onGracefulShutdown: () => void | Promise<void>;
  onForceExit: () => never;
}

export function installSignalHandlers(callbacks: SignalShutdownCallbacks): () => void {
  let state: SignalHandlerState = "idle";

  const handler = (): void => {
    const next = nextSignalAction(state);
    state = next.state;
    if (next.action === "force-exit") {
      callbacks.onForceExit();
    } else {
      void callbacks.onGracefulShutdown();
    }
  };

  process.on("SIGINT", handler);
  process.on("SIGTERM", handler);

  return () => {
    process.off("SIGINT", handler);
    process.off("SIGTERM", handler);
  };
}
