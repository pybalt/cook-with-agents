import type { PlanStep } from "../dag/index.js";
import type { GrillConfig, SessionState } from "../types/types.js";
import type { CookPort } from "./loop-ports.js";
import {
  buildWorktreeContext,
  clearParallelRankWave,
  configWithCwd,
  ensureRankChildWorktree,
  listCompletedStepIds,
  openDishParentWorktree,
  runParallelContinueRank,
  runParallelFixRank,
  runParallelImplementRank,
  runWaveMergeChain,
  selectParallelReadyWave,
  type ChildMergeOutcome,
  type ParallelCookOutcome,
  type RankParallelDeps,
  defaultWorktreeLifecyclePorts,
  defaultMergeAuditPorts,
} from "./rank-parallel.js";

export const WIDTH1_PARALLEL_LIMIT = 1;

export type {
  MergeAuditPorts,
  RankParallelDeps,
  RankParallelDeps as RankWidth1Deps,
  WorktreeLifecyclePorts,
  ParallelCookOutcome as Width1CookOutcome,
  ChildMergeOutcome as Width1MergeOutcome,
} from "./rank-parallel.js";
export { defaultMergeAuditPorts, defaultWorktreeLifecyclePorts } from "./rank-parallel.js";
export {
  buildWorktreeContext,
  configWithCwd,
  listCompletedStepIds,
  openDishParentWorktree,
} from "./rank-parallel.js";

export function selectWidth1ReadyStep(
  planMarkdown: string,
  completedIds?: readonly string[],
): PlanStep | null {
  const wave = selectParallelReadyWave(planMarkdown, WIDTH1_PARALLEL_LIMIT, completedIds);
  return wave[0] ?? null;
}

export async function ensureWidth1ChildWorktree(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  stepId: string,
  deps: RankParallelDeps = {},
) {
  return ensureRankChildWorktree(sourceCheckout, harnessConfig, session, stepId, deps);
}

export async function runWidth1MergeChain(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  stepId: string,
  deps: RankParallelDeps = {},
): Promise<ChildMergeOutcome> {
  return runWaveMergeChain(sourceCheckout, harnessConfig, session, [stepId], deps);
}

export async function runWidth1ImplementRank(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  createCook: (cwd: string, stepId: string) => CookPort,
  promptForStep: (stepId: string) => string,
  deps: RankParallelDeps = {},
): Promise<ParallelCookOutcome> {
  const narrowed = { ...harnessConfig, maxParallelSteps: WIDTH1_PARALLEL_LIMIT };
  return runParallelImplementRank(
    sourceCheckout,
    narrowed,
    session,
    createCook,
    promptForStep,
    deps,
  );
}

export async function runWidth1FixRank(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  createCook: (cwd: string, stepId: string) => CookPort,
  fixPrompt: string,
  deps: RankParallelDeps = {},
): Promise<ParallelCookOutcome> {
  return runParallelFixRank(
    sourceCheckout,
    harnessConfig,
    session,
    createCook,
    fixPrompt,
    deps,
  );
}

export function clearWidth1RankStep(session: SessionState): void {
  clearParallelRankWave(session);
}

export function selectWidth1ReadyWave(
  planMarkdown: string,
  completedIds?: readonly string[],
): PlanStep[] {
  return selectParallelReadyWave(planMarkdown, WIDTH1_PARALLEL_LIMIT, completedIds);
}

export { runParallelContinueRank };
