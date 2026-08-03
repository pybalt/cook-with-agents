import { type PlanStep } from "../dag/index.js";
import { type ChildWorktreeRef, type ParentWorktreeRef, type WorktreeContext } from "../kitchen/worktrees/index.js";
import type { GrillConfig, SessionState } from "../types/types.js";
import type { CookPort } from "./loop-ports.js";
import { type MergeAuditPorts } from "./merge-audit-stub.js";
export type { MergeAuditPorts } from "./merge-audit-stub.js";
export { defaultMergeAuditPorts } from "./merge-audit-stub.js";
export interface WorktreeLifecyclePorts {
    ensureParentWorktree(ctx: WorktreeContext): ParentWorktreeRef;
    ensureChildWorktree(ctx: WorktreeContext, stepId: string): ChildWorktreeRef;
    rebaseChildOntoParentIfStale(ctx: WorktreeContext, stepId: string): "already-current" | "rebased";
    mergeChildIntoParent(ctx: WorktreeContext, stepId: string): void;
    removeChildWorktree(ctx: WorktreeContext, stepId: string): void;
}
export interface RankParallelDeps {
    worktrees?: WorktreeLifecyclePorts;
    mergeAudit?: MergeAuditPorts;
    isShutdownRequested?: () => boolean;
}
export type RankWidth1Deps = RankParallelDeps;
export declare const defaultWorktreeLifecyclePorts: WorktreeLifecyclePorts;
export declare function configWithCwd(config: GrillConfig, cwd: string): GrillConfig;
export declare function buildWorktreeContext(sourceCheckout: string, config: GrillConfig, session: SessionState): WorktreeContext;
export declare function listCompletedStepIds(planMarkdown: string): string[];
export declare function selectParallelReadyWave(planMarkdown: string, maxParallelSteps: number, completedIds?: readonly string[]): PlanStep[];
export declare function listActiveRankStepIds(session: SessionState): string[];
export declare function listOrphanChildStepIds(session: SessionState): string[];
export declare function listDishChildStepIdsFromDisk(ctx: WorktreeContext): string[];
export declare function listReconciledOrphanChildStepIds(ctx: WorktreeContext, session: SessionState): string[];
export declare function scrubOrphanRankChildren(sourceCheckout: string, harnessConfig: GrillConfig, session: SessionState, deps?: RankParallelDeps): Promise<string[]>;
export declare function teardownRankChildren(sourceCheckout: string, harnessConfig: GrillConfig, session: SessionState, deps?: RankParallelDeps, keepStepIds?: readonly string[]): Promise<string[]>;
export declare function removeOrphanRankChildren(sourceCheckout: string, harnessConfig: GrillConfig, session: SessionState, stepIds: readonly string[], deps?: RankParallelDeps): Promise<string[]>;
export declare function openDishParentWorktree(sourceCheckout: string, config: GrillConfig, session: SessionState, deps?: RankParallelDeps): string;
export type ChildMergeOutcome = {
    type: "merged";
} | {
    type: "audit-fix";
    stepId: string;
    scope: "child" | "parent";
} | {
    type: "audit-invalid-output";
    stepId: string;
    scope: "child" | "parent";
} | {
    type: "audit-transport-exhausted";
    stepId: string;
    scope: "child" | "parent";
} | {
    type: "audit-rollback";
    stepId: string;
    scope: "child" | "parent";
} | {
    type: "merge-conflict";
    stepId: string;
    parentPath: string;
    childPath: string;
} | {
    type: "merge-recovery-failed";
    stepId: string;
    detail: string;
};
export type WaveMergeOutcome = ChildMergeOutcome;
export declare function runChildMergeForStep(sourceCheckout: string, harnessConfig: GrillConfig, session: SessionState, stepId: string, deps?: RankParallelDeps): Promise<ChildMergeOutcome>;
export declare function runSerializedChildMerges(sourceCheckout: string, harnessConfig: GrillConfig, session: SessionState, stepIds: readonly string[], deps?: RankParallelDeps): Promise<ChildMergeOutcome>;
export declare function runWaveMergeChain(sourceCheckout: string, harnessConfig: GrillConfig, session: SessionState, stepIds: readonly string[], deps?: RankParallelDeps): Promise<ChildMergeOutcome>;
export type ParallelCookOutcome = {
    type: "implemented";
    stepId: string;
    stepIds: string[];
} | {
    type: "blocked";
    output: string;
} | {
    type: "no-ready-step";
} | {
    type: "cancelled";
} | {
    type: "merge-conflict";
    stepId: string;
} | {
    type: "merge-recovery-failed";
    stepId: string;
} | {
    type: "audit-fix";
    stepId: string;
    scope: "child" | "parent";
} | {
    type: "audit-invalid-output";
    stepId: string;
    scope: "child" | "parent";
} | {
    type: "audit-transport-exhausted";
    stepId: string;
    scope: "child" | "parent";
} | {
    type: "audit-rollback";
    stepId: string;
    scope: "child" | "parent";
} | {
    type: "transport-exhausted";
    stepId: string;
    madeProgress: boolean;
} | {
    type: "cook-failed";
    stepId: string;
    madeProgress: boolean;
};
export type Width1CookOutcome = ParallelCookOutcome;
export declare function ensureRankChildWorktree(sourceCheckout: string, harnessConfig: GrillConfig, session: SessionState, stepId: string, deps?: RankParallelDeps): Promise<ChildWorktreeRef>;
export declare function listStepsNeedingCook(session: SessionState, waveStepIds: readonly string[]): string[];
export declare function listStepsReadyToMerge(session: SessionState, waveStepIds: readonly string[]): string[];
export declare function runParallelImplementRank(sourceCheckout: string, harnessConfig: GrillConfig, session: SessionState, createCook: (cwd: string, stepId: string) => CookPort, promptForStep: (stepId: string) => string, deps?: RankParallelDeps): Promise<ParallelCookOutcome>;
export declare function runParallelContinueRank(sourceCheckout: string, harnessConfig: GrillConfig, session: SessionState, createCook: (cwd: string, stepId: string) => CookPort, promptForStep: (stepId: string) => string, deps?: RankParallelDeps, logLabel?: "implement" | "fix"): Promise<ParallelCookOutcome>;
export declare function runParallelFixRank(sourceCheckout: string, harnessConfig: GrillConfig, session: SessionState, createCook: (cwd: string, stepId: string) => CookPort, fixPrompt: string, deps?: RankParallelDeps): Promise<ParallelCookOutcome>;
export declare function clearParallelRankWave(session: SessionState): void;
