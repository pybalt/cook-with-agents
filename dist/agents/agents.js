import { CursorAgentProvider } from "../providers/cursor/cursor-provider.js";
export async function runChef(config, prompt, hooks) {
    const provider = new CursorAgentProvider(config);
    return provider.runChef(prompt, hooks);
}
export class CookSession {
    session;
    constructor(config, existingAgentId, onAgentIdChange, hooks) {
        const provider = new CursorAgentProvider(config);
        this.session = provider.createCookSession({
            existingSessionId: existingAgentId,
            onSessionIdChange: onAgentIdChange,
            hooks,
        });
    }
    get agentId() {
        return this.session.sessionId;
    }
    send(prompt) {
        return this.session.send(prompt);
    }
    cancelActiveRun() {
        return this.session.cancelActiveRun();
    }
    close() {
        return this.session.close();
    }
}
//# sourceMappingURL=agents.js.map