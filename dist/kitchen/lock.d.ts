import type { GrillConfig } from "../types/types.js";
export declare const STALE_HEARTBEAT_MS = 120000;
export declare const TAKEOVER_GRACE_MS = 10000;
export declare const HEARTBEAT_INTERVAL_MS = 30000;
export declare class LockHeldError extends Error {
    readonly holderPid: number | null;
    constructor(holderPid: number | null);
}
export declare class LockCorruptError extends Error {
    constructor(message?: string);
}
export interface HarnessLock {
    readonly ownerToken: string;
    heartbeat(): void;
    release(): void;
}
export interface AcquireHarnessLockOptions {
    dishId?: string;
    takeoverStale?: boolean;
}
export interface LockFileV2 {
    version: 2;
    ownerToken: string;
    pid: number;
    dishId?: string;
    cwd: string;
    startedAt: string;
    heartbeatAt: string;
}
export declare function acquireHarnessLock(config: GrillConfig, options?: AcquireHarnessLockOptions): HarnessLock;
