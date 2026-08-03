export type AgentPhaseOutcome<T> = {
    status: "ok";
    value: T;
} | {
    status: "transport-exhausted";
} | {
    status: "invalid-output";
    output: string;
};
