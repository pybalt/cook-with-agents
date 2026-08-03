import { InfrastructureError, InvalidAgentOutputError, ProviderFatalError, RecoverableSessionError, } from "./errors.js";
import { isNodeTransportFailure } from "./is-node-transport-failure.js";
export function classifyFailure(err) {
    if (err instanceof RecoverableSessionError) {
        return "transport";
    }
    if (err instanceof ProviderFatalError) {
        return "provider-fatal";
    }
    if (err instanceof InvalidAgentOutputError) {
        return "invalid-agent-output";
    }
    if (err instanceof InfrastructureError) {
        return "infrastructure";
    }
    if (isNodeTransportFailure(err)) {
        return "transport";
    }
    return "operational";
}
//# sourceMappingURL=failure-taxonomy.js.map