import { nextSignalAction } from "../loop/signal-shutdown.js";
function assert(condition, message) {
    if (!condition) {
        throw new Error(`signal-shutdown selfcheck failed: ${message}`);
    }
}
function runSignalShutdownSelfcheck() {
    const first = nextSignalAction("idle");
    assert(first.state === "shutting-down" && first.action === "graceful-shutdown", "first signal should request graceful shutdown");
    const second = nextSignalAction(first.state);
    assert(second.state === "shutting-down" && second.action === "force-exit", "second signal should force-exit");
    const third = nextSignalAction(second.state);
    assert(third.action === "force-exit", "further signals should keep force-exit");
}
runSignalShutdownSelfcheck();
//# sourceMappingURL=signal-shutdown.selfcheck.js.map