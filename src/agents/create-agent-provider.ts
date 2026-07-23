import type { GrillConfig } from "../types/types.js";
import { CursorAgentProvider } from "../providers/cursor/cursor-provider.js";
import type { AgentProvider } from "./provider.js";

function unknownProviderError(providerId: string): Error {
  return new Error(`Unknown agent provider "${providerId}"; only "cursor" is available`);
}

export function createAgentProvider(config: GrillConfig): AgentProvider {
  const providerId = config.provider ?? "cursor";
  switch (providerId) {
    case "cursor":
      return new CursorAgentProvider(config);
    default:
      throw unknownProviderError(providerId);
  }
}
