import type { GrillConfig, RecoveryIntent, SessionState } from "../types/types.js";
export type TransportRetryOutcome<T> = {
    status: "ok";
    value: T;
} | {
    status: "exhausted";
};
export declare function transportBackoffMs(attempt: number): number;
export declare function runWithTransportRetry<T>(config: GrillConfig, session: SessionState, phaseLabel: string, fn: () => Promise<T>): Promise<TransportRetryOutcome<T>>;
export declare function escalateTransportExhaustion(config: GrillConfig, session: SessionState, phaseLabel: string, intent?: RecoveryIntent, options?: {
    stepId?: string;
    courseIndex?: number;
}): void;
