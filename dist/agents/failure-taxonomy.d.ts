export type FailureClass = "transport" | "provider-fatal" | "invalid-agent-output" | "operational" | "infrastructure";
export declare function classifyFailure(err: unknown): FailureClass;
