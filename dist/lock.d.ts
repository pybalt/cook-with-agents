import type { GrillConfig } from "./types/types.js";
export declare class LockHeldError extends Error {
    readonly holderPid: number | null;
    constructor(holderPid: number | null);
}
export interface HarnessLock {
    release(): void;
}
export declare function acquireHarnessLock(config: GrillConfig): HarnessLock;
