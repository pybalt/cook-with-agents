import { AgentBusyError, AgentNotFoundError, CursorAgentError, } from "@cursor/sdk";
import { isNodeTransportFailure } from "../../agents/is-node-transport-failure.js";
import { ProviderFatalError, RecoverableSessionError } from "../../agents/errors.js";
function isAgentBusyError(err) {
    if (err instanceof AgentBusyError)
        return true;
    const message = err instanceof Error ? err.message : String(err);
    return /agent already has active run/i.test(message);
}
function isStaleAgentError(err) {
    if (err instanceof AgentNotFoundError)
        return true;
    const message = err instanceof Error ? err.message : String(err);
    return /agent not found|not found|stale/i.test(message);
}
export function classifyProviderError(err) {
    if (err instanceof RecoverableSessionError) {
        return "recoverable";
    }
    if (isAgentBusyError(err) || isStaleAgentError(err)) {
        return "recoverable";
    }
    if (isNodeTransportFailure(err)) {
        return "recoverable";
    }
    if (err instanceof ProviderFatalError) {
        return "fatal";
    }
    if (err instanceof CursorAgentError) {
        return "fatal";
    }
    return "fatal";
}
export function isRecoverableCursorError(err) {
    return classifyProviderError(err) === "recoverable";
}
export function toRecoverableSessionError(err) {
    if (err instanceof RecoverableSessionError)
        return err;
    const message = err instanceof Error ? err.message : String(err);
    return new RecoverableSessionError(message);
}
export function toProviderStartupFatalError(err, role) {
    if (err instanceof ProviderFatalError)
        return err;
    if (err instanceof CursorAgentError) {
        return new ProviderFatalError(`${role} startup failed: ${err.message}`);
    }
    return err instanceof Error ? err : new Error(String(err));
}
export function toChefStartupFatalError(err) {
    return toProviderStartupFatalError(err, "chef");
}
export function toCookResumeFatalError(err) {
    if (err instanceof ProviderFatalError)
        return err;
    if (err instanceof CursorAgentError) {
        return new ProviderFatalError(`cook resume failed: ${err.message}`);
    }
    return err instanceof Error ? err : new Error(String(err));
}
export function toCookFatalError(err) {
    if (err instanceof ProviderFatalError)
        return err;
    if (err instanceof RecoverableSessionError)
        return err;
    if (err instanceof CursorAgentError) {
        return new ProviderFatalError(err.message);
    }
    return err instanceof Error ? err : new Error(String(err));
}
//# sourceMappingURL=cursor-errors.js.map