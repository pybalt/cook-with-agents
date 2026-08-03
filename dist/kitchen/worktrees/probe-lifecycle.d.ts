import { type GitRunner } from "./git-runner.js";
export interface SandboxWorktreeRef {
    angleId: string;
    path: string;
    branch: string;
}
export declare function ensureSandboxWorktree(sourceCheckout: string, probeDir: string, probeId: string, angleId: string, git: GitRunner): SandboxWorktreeRef;
export declare function commitSandboxIfDirty(probeDir: string, probeId: string, sandboxPath: string, message: string, git: GitRunner): boolean;
export declare function captureSandboxDiff(probeDir: string, probeId: string, sandboxPath: string, baseCommit: string, git: GitRunner): string;
export declare function removeSandboxWorktree(sourceCheckout: string, probeDir: string, probeId: string, angleId: string, git: GitRunner): void;
export declare function listOrphanSandboxIds(probeDir: string, liveAngleIds: readonly string[]): string[];
