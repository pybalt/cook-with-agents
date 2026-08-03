export class RecoverableSessionError extends Error {
    constructor(message) {
        super(message);
        this.name = "RecoverableSessionError";
    }
}
export class ProviderFatalError extends Error {
    constructor(message) {
        super(message);
        this.name = "ProviderFatalError";
    }
}
export class InvalidAgentOutputError extends Error {
    constructor(message) {
        super(message);
        this.name = "InvalidAgentOutputError";
    }
}
export class InfrastructureError extends Error {
    constructor(message) {
        super(message);
        this.name = "InfrastructureError";
    }
}
//# sourceMappingURL=errors.js.map