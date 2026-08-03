import { clearParallelRankWave, ensureRankChildWorktree, runParallelContinueRank, runParallelFixRank, runParallelImplementRank, runWaveMergeChain, selectParallelReadyWave, } from "./rank-parallel.js";
export const WIDTH1_PARALLEL_LIMIT = 1;
export { defaultMergeAuditPorts, defaultWorktreeLifecyclePorts } from "./rank-parallel.js";
export { buildWorktreeContext, configWithCwd, listCompletedStepIds, openDishParentWorktree, } from "./rank-parallel.js";
export function selectWidth1ReadyStep(planMarkdown, completedIds) {
    const wave = selectParallelReadyWave(planMarkdown, WIDTH1_PARALLEL_LIMIT, completedIds);
    return wave[0] ?? null;
}
export async function ensureWidth1ChildWorktree(sourceCheckout, harnessConfig, session, stepId, deps = {}) {
    return ensureRankChildWorktree(sourceCheckout, harnessConfig, session, stepId, deps);
}
export async function runWidth1MergeChain(sourceCheckout, harnessConfig, session, stepId, deps = {}) {
    return runWaveMergeChain(sourceCheckout, harnessConfig, session, [stepId], deps);
}
export async function runWidth1ImplementRank(sourceCheckout, harnessConfig, session, createCook, promptForStep, deps = {}) {
    const narrowed = { ...harnessConfig, maxParallelSteps: WIDTH1_PARALLEL_LIMIT };
    return runParallelImplementRank(sourceCheckout, narrowed, session, createCook, promptForStep, deps);
}
export async function runWidth1FixRank(sourceCheckout, harnessConfig, session, createCook, fixPrompt, deps = {}) {
    return runParallelFixRank(sourceCheckout, harnessConfig, session, createCook, fixPrompt, deps);
}
export function clearWidth1RankStep(session) {
    clearParallelRankWave(session);
}
export function selectWidth1ReadyWave(planMarkdown, completedIds) {
    return selectParallelReadyWave(planMarkdown, WIDTH1_PARALLEL_LIMIT, completedIds);
}
export { runParallelContinueRank };
//# sourceMappingURL=rank-width1.js.map