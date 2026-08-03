export function adaptCookSessionPort(session) {
    return {
        get agentId() {
            return session.sessionId;
        },
        send: (prompt) => session.send(prompt),
        cancelActiveRun: () => session.cancelActiveRun(),
        close: () => session.close(),
    };
}
//# sourceMappingURL=cook-port-adapter.js.map