export function nextSignalAction(state) {
    if (state === "idle") {
        return { state: "shutting-down", action: "graceful-shutdown" };
    }
    return { state: "shutting-down", action: "force-exit" };
}
export function installSignalHandlers(callbacks) {
    let state = "idle";
    const handler = () => {
        const next = nextSignalAction(state);
        state = next.state;
        if (next.action === "force-exit") {
            callbacks.onForceExit();
        }
        else {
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
//# sourceMappingURL=signal-shutdown.js.map