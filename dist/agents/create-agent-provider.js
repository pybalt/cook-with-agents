import { CursorAgentProvider } from "../providers/cursor/cursor-provider.js";
function unknownProviderError(providerId) {
    return new Error(`Unknown agent provider "${providerId}"; only "cursor" is available`);
}
export function createAgentProvider(config) {
    const providerId = config.provider ?? "cursor";
    switch (providerId) {
        case "cursor":
            return new CursorAgentProvider(config);
        default:
            throw unknownProviderError(providerId);
    }
}
//# sourceMappingURL=create-agent-provider.js.map