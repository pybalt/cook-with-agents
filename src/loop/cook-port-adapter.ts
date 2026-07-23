import type { CookSessionPort } from "../agents/provider.js";
import type { CookPort } from "./loop-ports.js";

export function adaptCookSessionPort(session: CookSessionPort): CookPort {
  return {
    get agentId() {
      return session.sessionId;
    },
    send: (prompt) => session.send(prompt),
    cancelActiveRun: () => session.cancelActiveRun(),
    close: () => session.close(),
  };
}
