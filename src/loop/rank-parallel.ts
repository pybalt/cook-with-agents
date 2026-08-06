import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { parsePlanDag, selectReadyRank, type PlanStep } from "../dag/index.js";
import {
  appendMergeAuditNotes,
  appendRecoveryNotes,
  clearChildWorktreePath,
  clearCookedRankSteps,
  clearCurrentRankWave,
  clearMergedRankSteps,
  clearRankTracking,
  clearReconciledRankSteps,
  log,
  promoteReconciledToCooked,
  readPlanMarkdown,
  recordChildWorktreePath,
  recordCookedRankStep,
  recordMergedRankStep,
  recordReconciledRankStep,
  resetMergeAuditNotes,
  saveSession,
  sessionDir,
  setCurrentRankStep,
  setCurrentRankStepIds,
  setParentWorktreePath,
} from "../kitchen/state.js";
import {
  ensureChildWorktree,
  ensureParentWorktree,
  ensureRecordedParentWorktree,
  mergeChildIntoParent,
  rebaseChildOntoParentIfStale,
  removeChildWorktree,
  rollbackRankChildren,
  commitChildWorktreeIfDirty,
  deliverChildCandidateWithDefaultGit,
  formatCandidateRecoveryNote,
  dishTreesRoot,
  worktreeHasGitMarker,
  createProcessGitRunner,
  runGitOrThrow,
  WorktreeBranchHeldError,
  WorktreeMergeConflictError,
  WorktreeMergeRecoveryError,
  WorktreeRebaseConflictError,
  listChildStepCommits,
  parentBranchName,
  type ChildWorktreeRef,
  type ParentWorktreeRef,
  type WorktreeContext,
} from "../kitchen/worktrees/index.js";
import { readParentHeadSha } from "../plating/plating-checkpoint.js";
import type { StepCommit } from "../kitchen/events.js";
import {
  buildDishTransportResumeBrief,
  wrapPromptWithTransportResume,
} from "../kitchen/transport-resume.js";
import type { GrillConfig, SessionState } from "../types/types.js";
import { classifyFailure } from "../agents/failure-taxonomy.js";
import type { CookPort } from "./loop-ports.js";
import {
  defaultMergeAuditPorts,
  mergeAuditPassed,
  type MergeAuditPorts,
} from "./merge-audit-stub.js";
import { runAgentPhaseCall } from "./agent-phase.js";
import { failDishOnProviderFatal } from "./fail-dish.js";
import {
  resolveWavePartialProgress,
  type SalvageableCookEarlyOutcome,
  type WavePartialMergeInput,
  type WavePartialMergeOutcome,
} from "./wave-partial-progress.js";

export type { MergeAuditPorts } from "./merge-audit-stub.js";
export { defaultMergeAuditPorts } from "./merge-audit-stub.js";

export interface WorktreeLifecyclePorts {
  ensureParentWorktree(ctx: WorktreeContext): ParentWorktreeRef;
  ensureRecordedParentWorktree?(
    ctx: WorktreeContext,
    recordedPath: string | null | undefined,
  ): ParentWorktreeRef;
  ensureChildWorktree(ctx: WorktreeContext, stepId: string): ChildWorktreeRef;
  rebaseChildOntoParentIfStale(
    ctx: WorktreeContext,
    stepId: string,
  ): "already-current" | "rebased";
  mergeChildIntoParent(ctx: WorktreeContext, stepId: string): void;
  removeChildWorktree(ctx: WorktreeContext, stepId: string): void;
}

export interface RankParallelDeps {
  worktrees?: WorktreeLifecyclePorts;
  mergeAudit?: MergeAuditPorts;
  isShutdownRequested?: () => boolean;
  onStepCommits?: (stepId: string, commits: StepCommit[]) => void;
}

export type RankWidth1Deps = RankParallelDeps;

export const defaultWorktreeLifecyclePorts: WorktreeLifecyclePorts = {
  ensureParentWorktree,
  ensureRecordedParentWorktree,
  ensureChildWorktree,
  rebaseChildOntoParentIfStale,
  mergeChildIntoParent,
  removeChildWorktree,
};

export function configWithCwd(config: GrillConfig, cwd: string): GrillConfig {
  return { ...config, cwd: resolve(cwd) };
}

export function buildWorktreeContext(
  sourceCheckout: string,
  config: GrillConfig,
  session: SessionState,
): WorktreeContext {
  return {
    sourceCheckout: resolve(sourceCheckout),
    dishSessionDir: sessionDir(config, session.sessionId),
    sessionId: session.sessionId,
  };
}

export function listCompletedStepIds(planMarkdown: string): string[] {
  const steps = parsePlanDag(planMarkdown);
  return steps.filter((step) => step.done).map((step) => step.id);
}

export function selectParallelReadyWave(
  planMarkdown: string,
  maxParallelSteps: number,
  completedIds?: readonly string[],
): PlanStep[] {
  const steps = parsePlanDag(planMarkdown);
  const completed = completedIds ?? listCompletedStepIds(planMarkdown);
  return selectReadyRank(steps, completed, maxParallelSteps);
}

export function listActiveRankStepIds(session: SessionState): string[] {
  if (session.currentRankStepIds && session.currentRankStepIds.length > 0) {
    return [...session.currentRankStepIds];
  }
  if (session.currentRankId) {
    return [session.currentRankId];
  }
  return [];
}

export function listOrphanChildStepIds(session: SessionState): string[] {
  const active = new Set(listActiveRankStepIds(session));
  return Object.keys(session.childWorktreePaths ?? {}).filter((stepId) => !active.has(stepId));
}

export function listDishChildStepIdsFromDisk(
  ctx: WorktreeContext,
): string[] {
  const treesRoot = dishTreesRoot(ctx.dishSessionDir);
  if (!existsSync(treesRoot)) {
    return [];
  }
  return readdirSync(treesRoot)
    .filter((name) => name.startsWith("step-"))
    .map((name) => name.slice("step-".length))
    .filter(Boolean);
}

export function listReconciledOrphanChildStepIds(
  ctx: WorktreeContext,
  session: SessionState,
): string[] {
  const active = new Set(listActiveRankStepIds(session));
  const sessionIds = Object.keys(session.childWorktreePaths ?? {});
  const diskIds = listDishChildStepIdsFromDisk(ctx);
  const all = new Set([...sessionIds, ...diskIds]);
  return [...all].filter((stepId) => !active.has(stepId));
}

const worktreeQueues = new Map<string, Promise<unknown>>();

function enqueueWorktreeOp<T>(sessionId: string, op: () => Promise<T>): Promise<T> {
  const previous = worktreeQueues.get(sessionId) ?? Promise.resolve();
  const next = previous.then(op, op);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  worktreeQueues.set(sessionId, settled);
  void settled.finally(() => {
    if (worktreeQueues.get(sessionId) === settled) {
      worktreeQueues.delete(sessionId);
    }
  });
  return next;
}

export async function scrubOrphanRankChildren(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  deps: RankParallelDeps = {},
): Promise<string[]> {
  const ctx = buildWorktreeContext(sourceCheckout, harnessConfig, session);
  const orphans = listReconciledOrphanChildStepIds(ctx, session);
  if (orphans.length === 0) {
    return [];
  }
  return removeOrphanRankChildren(sourceCheckout, harnessConfig, session, orphans, deps);
}

export async function teardownRankChildren(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  deps: RankParallelDeps = {},
  keepStepIds: readonly string[] = [],
): Promise<string[]> {
  const keep = new Set(keepStepIds);
  const ctx = buildWorktreeContext(sourceCheckout, harnessConfig, session);
  const toRemove = listReconciledOrphanChildStepIds(ctx, session)
    .concat(listActiveRankStepIds(session))
    .filter((id, index, arr) => arr.indexOf(id) === index && !keep.has(id));
  const removed = await removeOrphanRankChildren(
    sourceCheckout,
    harnessConfig,
    session,
    toRemove,
    deps,
  );
  if (keep.size === 0) {
    clearRankTracking(session);
  }
  saveSession(harnessConfig, session);
  log(
    harnessConfig,
    session,
    `force teardown removed rank children: ${removed.join(", ") || "(none)"}`,
  );
  return removed;
}

export async function removeOrphanRankChildren(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  stepIds: readonly string[],
  deps: RankParallelDeps = {},
): Promise<string[]> {
  if (stepIds.length === 0) {
    return [];
  }
  return enqueueWorktreeOp(session.sessionId, async () => {
    const worktrees = deps.worktrees ?? defaultWorktreeLifecyclePorts;
    const ctx = buildWorktreeContext(sourceCheckout, harnessConfig, session);
    const rollback = rollbackRankChildren(ctx, stepIds);
    for (const stepId of rollback.removedStepIds) {
      clearChildWorktreePath(session, stepId);
    }
    saveSession(harnessConfig, session);
    log(
      harnessConfig,
      session,
      `removed orphan rank children: ${rollback.removedStepIds.join(", ") || "(none)"}`,
    );
    return rollback.removedStepIds;
  });
}

export function openDishParentWorktree(
  sourceCheckout: string,
  config: GrillConfig,
  session: SessionState,
  deps: RankParallelDeps = {},
): string {
  const worktrees = deps.worktrees ?? defaultWorktreeLifecyclePorts;
  const ctx = buildWorktreeContext(sourceCheckout, config, session);

  if (worktrees.ensureRecordedParentWorktree) {
    const parent = worktrees.ensureRecordedParentWorktree(ctx, session.parentWorktreePath);
    if (parent.path !== session.parentWorktreePath) {
      setParentWorktreePath(session, parent.path);
      saveSession(config, session);
    }
    return parent.path;
  }

  if (session.parentWorktreePath && existsSync(session.parentWorktreePath)) {
    return session.parentWorktreePath;
  }

  const parent = worktrees.ensureParentWorktree(ctx);
  setParentWorktreePath(session, parent.path);
  saveSession(config, session);
  return parent.path;
}

export type ChildMergeOutcome =
  | { type: "merged" }
  | { type: "audit-fix"; stepId: string; scope: "child" | "parent" }
  | { type: "audit-invalid-output"; stepId: string; scope: "child" | "parent" }
  | { type: "audit-transport-exhausted"; stepId: string; scope: "child" | "parent" }
  | { type: "audit-rollback"; stepId: string; scope: "child" | "parent" }
  | { type: "merge-conflict"; stepId: string; parentPath: string; childPath: string }
  | { type: "merge-recovery-failed"; stepId: string; detail: string };

export type WaveMergeOutcome = ChildMergeOutcome;

async function readPreWaveParentHead(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  deps: RankParallelDeps,
): Promise<string> {
  return enqueueWorktreeOp(session.sessionId, async () => {
    const worktrees = deps.worktrees ?? defaultWorktreeLifecyclePorts;
    const ctx = buildWorktreeContext(sourceCheckout, harnessConfig, session);
    const parent = worktrees.ensureParentWorktree(ctx);
    return readParentHeadSha(parent.path);
  });
}

function resetParentHardToSha(
  ctx: WorktreeContext,
  deps: RankParallelDeps,
  preWaveParentSha: string,
): void {
  const worktrees = deps.worktrees ?? defaultWorktreeLifecyclePorts;
  const parent = worktrees.ensureParentWorktree(ctx);
  runGitOrThrow(createProcessGitRunner(), parent.path, ["reset", "--hard", preWaveParentSha]);
}

async function handleMergeRollbackRank(
  harnessConfig: GrillConfig,
  session: SessionState,
  ctx: WorktreeContext,
  stepIds: readonly string[],
  triggerStepId: string,
  scope: "child" | "parent",
  deps: RankParallelDeps,
  preWaveParentSha?: string,
): Promise<ChildMergeOutcome> {
  return enqueueWorktreeOp(session.sessionId, async () => {
    if (preWaveParentSha) {
      resetParentHardToSha(ctx, deps, preWaveParentSha);
    }
    const rollback = rollbackRankChildren(ctx, stepIds);
    const parentNote = preWaveParentSha
      ? `; parent reset to ${preWaveParentSha.slice(0, 12)}`
      : "";
    appendRecoveryNotes(
      session,
      `Merge audit ROLLBACK_RANK on ${scope} for step "${triggerStepId}"${parentNote}; removed children: ${rollback.removedStepIds.join(", ") || "(none)"}`,
    );
    for (const stepId of rollback.removedStepIds) {
      clearChildWorktreePath(session, stepId);
    }
    clearCurrentRankWave(session);
    saveSession(harnessConfig, session);
    log(harnessConfig, session, `merge audit rollback on step ${triggerStepId}`);
    return { type: "audit-rollback", stepId: triggerStepId, scope };
  });
}

function childHasStepCommits(session: SessionState, stepId: string): boolean {
  const childPath = session.childWorktreePaths?.[stepId];
  if (!childPath) {
    return false;
  }
  try {
    return listChildStepCommits(childPath, parentBranchName(session.sessionId)).length > 0;
  } catch {
    return false;
  }
}

async function runChildAuditAndMerge(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  stepId: string,
  deps: RankParallelDeps,
  preWaveParentSha?: string,
): Promise<ChildMergeOutcome> {
  const worktrees = deps.worktrees ?? defaultWorktreeLifecyclePorts;
  const mergeAudit = deps.mergeAudit ?? defaultMergeAuditPorts;
  const ctx = buildWorktreeContext(sourceCheckout, harnessConfig, session);

  try {
    await enqueueWorktreeOp(session.sessionId, async () => {
      const rebaseResult = worktrees.rebaseChildOntoParentIfStale(ctx, stepId);
      if (rebaseResult === "rebased") {
        log(harnessConfig, session, `rebased step ${stepId} onto parent before merge audit`);
      }
    });
  } catch (err) {
    if (err instanceof WorktreeRebaseConflictError) {
      appendRecoveryNotes(
        session,
        `Rebase conflict on step "${stepId}" onto current parent; child retained at ${err.childPath}`,
      );
      appendMergeAuditNotes(
        session,
        `rebase:${stepId}`,
        [
          `Rebasing this child onto the current parent branch (${err.parentBranch}) hit conflicts, so the rebase was aborted and the branch is back at its pre-rebase state.`,
          "A sibling step of this rank merged into the parent first, so your branch no longer sits on the parent tip.",
          `Rebase or replay your work onto ${err.parentBranch}, resolve the conflicting files, and commit — the chef has not audited this step yet.`,
        ].join("\n"),
      );
      setCurrentRankStep(session, stepId);
      saveSession(harnessConfig, session);
      return { type: "audit-fix", stepId, scope: "child" };
    }
    throw err;
  }

  const childAudit = await mergeAudit.runChildMergeAudit(stepId);
  if (childAudit.status === "transport-exhausted") {
    if (childHasStepCommits(session, stepId)) {
      log(
        harnessConfig,
        session,
        `child merge audit ${stepId} transport stalled — auto-PASS (child commits present)`,
      );
    } else {
      appendRecoveryNotes(
        session,
        `Transport exhausted during child merge audit for step "${stepId}"`,
      );
      setCurrentRankStep(session, stepId);
      saveSession(harnessConfig, session);
      return { type: "audit-transport-exhausted", stepId, scope: "child" };
    }
  } else if (childAudit.status === "invalid-output") {
    appendRecoveryNotes(
      session,
      `Merge audit invalid output on child for step "${stepId}" after format reprompt`,
    );
    setCurrentRankStep(session, stepId);
    saveSession(harnessConfig, session);
    return { type: "audit-invalid-output", stepId, scope: "child" };
  }
  if (childAudit.status === "verdict" && childAudit.verdict === "ROLLBACK_RANK") {
    const activeIds = listActiveRankStepIds(session);
    return await handleMergeRollbackRank(
      harnessConfig,
      session,
      ctx,
      activeIds.length > 0 ? activeIds : [stepId],
      stepId,
      "child",
      deps,
      preWaveParentSha,
    );
  }
  if (childAudit.status !== "transport-exhausted" && !mergeAuditPassed(childAudit)) {
    appendRecoveryNotes(
      session,
      `Merge audit FIX on child for step "${stepId}"; child worktree retained for fix-on-child`,
    );
    setCurrentRankStep(session, stepId);
    saveSession(harnessConfig, session);
    return { type: "audit-fix", stepId, scope: "child" };
  }

  await enqueueWorktreeOp(session.sessionId, async () => {
    promoteReconciledToCooked(session, stepId);
    saveSession(harnessConfig, session);
  });

  try {
    worktrees.mergeChildIntoParent(ctx, stepId);
  } catch (err) {
    if (err instanceof WorktreeMergeConflictError) {
      const childPath = session.childWorktreePaths?.[stepId] ?? "";
      appendRecoveryNotes(
        session,
        `Merge conflict on step "${stepId}"; parent restored clean; child retained at ${childPath}`,
      );
      appendMergeAuditNotes(
        session,
        `child:${stepId}`,
        [
          `Merging your branch (${err.childBranch}) into the parent worktree (${err.parentPath}) hit git conflicts; the merge was aborted and the parent restored clean.`,
          `Git reported: ${err.message}`,
          "A sibling step of this rank merged into the parent first, so overlapping hunks now conflict.",
          "Resolve the conflicts in your child worktree against the current parent branch and commit — the chef will re-audit this step afterwards.",
        ].join("\n"),
      );
      saveSession(harnessConfig, session);
      return {
        type: "merge-conflict",
        stepId,
        parentPath: err.parentPath,
        childPath,
      };
    }
    if (err instanceof WorktreeMergeRecoveryError) {
      appendRecoveryNotes(
        session,
        `Merge recovery failed on step "${stepId}": ${err.detail}`,
      );
      return { type: "merge-recovery-failed", stepId, detail: err.detail };
    }
    throw err;
  }

  return { type: "merged" };
}

async function removeMergedChildren(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  stepIds: readonly string[],
  deps: RankParallelDeps,
): Promise<void> {
  if (stepIds.length === 0) {
    return;
  }
  await enqueueWorktreeOp(session.sessionId, async () => {
    const worktrees = deps.worktrees ?? defaultWorktreeLifecyclePorts;
    const ctx = buildWorktreeContext(sourceCheckout, harnessConfig, session);
    for (const stepId of stepIds) {
      try {
        worktrees.removeChildWorktree(ctx, stepId);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        log(
          harnessConfig,
          session,
          `child worktree cleanup failed for step ${stepId}: ${detail}`,
        );
      }
      recordMergedRankStep(session, stepId);
      clearChildWorktreePath(session, stepId);
    }
    saveSession(harnessConfig, session);
  });
}

export async function runChildMergeForStep(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  stepId: string,
  deps: RankParallelDeps = {},
): Promise<ChildMergeOutcome> {
  const preWaveParentSha = await readPreWaveParentHead(sourceCheckout, harnessConfig, session, deps);
  const outcome = await runChildAuditAndMerge(
    sourceCheckout,
    harnessConfig,
    session,
    stepId,
    deps,
    preWaveParentSha,
  );
  if (outcome.type !== "merged") {
    return outcome;
  }
  await removeMergedChildren(sourceCheckout, harnessConfig, session, [stepId], deps);
  return { type: "merged" };
}

export async function runSerializedChildMerges(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  stepIds: readonly string[],
  deps: RankParallelDeps = {},
  preWaveParentSha?: string,
): Promise<ChildMergeOutcome> {
  const parentSha =
    preWaveParentSha ?? (await readPreWaveParentHead(sourceCheckout, harnessConfig, session, deps));
  for (const stepId of stepIds) {
    const outcome = await runChildAuditAndMerge(
      sourceCheckout,
      harnessConfig,
      session,
      stepId,
      deps,
      parentSha,
    );
    if (outcome.type !== "merged") {
      return outcome;
    }
    await removeMergedChildren(sourceCheckout, harnessConfig, session, [stepId], deps);
  }
  return { type: "merged" };
}

export interface ParentAuditForWaveOptions {
  childWorktreePaths?: Record<string, string>;
}

export async function runParentAuditForWave(
  harnessConfig: GrillConfig,
  session: SessionState,
  stepIds: readonly string[],
  deps: RankParallelDeps = {},
  options: ParentAuditForWaveOptions = {},
): Promise<ChildMergeOutcome> {
  const mergeAudit = deps.mergeAudit ?? defaultMergeAuditPorts;
  const waveStepIds = stepIds.length > 0 ? [...stepIds] : [""];
  const waveRepresentative = waveStepIds[0] ?? "";
  const parentAudit = await mergeAudit.runParentMergeAudit(
    waveStepIds,
    options.childWorktreePaths,
  );
  if (parentAudit.status === "transport-exhausted") {
    log(
      harnessConfig,
      session,
      `parent merge audit transport stalled — auto-PASS (wave [${stepIds.join(", ")}] already merged)`,
    );
  } else if (parentAudit.status === "invalid-output") {
    appendRecoveryNotes(
      session,
      `Merge audit invalid output on parent for wave [${stepIds.join(", ")}] after format reprompt`,
    );
    setCurrentRankStep(session, waveRepresentative);
    saveSession(harnessConfig, session);
    return { type: "audit-invalid-output", stepId: waveRepresentative, scope: "parent" };
  }
  if (parentAudit.status === "verdict" && parentAudit.verdict === "ROLLBACK_RANK") {
    saveSession(harnessConfig, session);
    return { type: "audit-rollback", stepId: waveRepresentative, scope: "parent" };
  }
  if (parentAudit.status !== "transport-exhausted" && !mergeAuditPassed(parentAudit)) {
    appendRecoveryNotes(
      session,
      `Merge audit FIX on parent for wave [${stepIds.join(", ")}]; parent progress kept, children merged and removed`,
    );
    saveSession(harnessConfig, session);
    return { type: "audit-fix", stepId: waveRepresentative, scope: "parent" };
  }

  return { type: "merged" };
}

export async function runWaveMergeChain(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  stepIds: readonly string[],
  deps: RankParallelDeps = {},
): Promise<ChildMergeOutcome> {
  const childWorktreePathSnapshot = { ...(session.childWorktreePaths ?? {}) };
  const preWaveParentSha = await readPreWaveParentHead(sourceCheckout, harnessConfig, session, deps);
  session.preWaveParentSha = preWaveParentSha;
  saveSession(harnessConfig, session);
  const childOutcome = await runSerializedChildMerges(
    sourceCheckout,
    harnessConfig,
    session,
    stepIds,
    deps,
    preWaveParentSha,
  );
  if (childOutcome.type !== "merged") {
    return childOutcome;
  }

  const parentOutcome = await runParentAuditForWave(
    harnessConfig,
    session,
    stepIds,
    deps,
    { childWorktreePaths: childWorktreePathSnapshot },
  );
  if (parentOutcome.type === "audit-rollback") {
    const ctx = buildWorktreeContext(sourceCheckout, harnessConfig, session);
    const activeIds = listActiveRankStepIds(session);
    const rolled = await handleMergeRollbackRank(
      harnessConfig,
      session,
      ctx,
      activeIds.length > 0 ? activeIds : stepIds,
      parentOutcome.stepId,
      "parent",
      deps,
      preWaveParentSha,
    );
    delete session.preWaveParentSha;
    saveSession(harnessConfig, session);
    return rolled;
  }
  if (parentOutcome.type === "merged") {
    delete session.preWaveParentSha;
    saveSession(harnessConfig, session);
  }
  return parentOutcome;
}

export async function rollbackParentToPreWaveSha(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  stepIds: readonly string[],
  triggerStepId: string,
  deps: RankParallelDeps = {},
): Promise<ChildMergeOutcome> {
  const preWaveParentSha = session.preWaveParentSha;
  const ctx = buildWorktreeContext(sourceCheckout, harnessConfig, session);
  const activeIds = listActiveRankStepIds(session);
  const rolled = await handleMergeRollbackRank(
    harnessConfig,
    session,
    ctx,
    activeIds.length > 0 ? activeIds : stepIds,
    triggerStepId,
    "parent",
    deps,
    preWaveParentSha,
  );
  delete session.preWaveParentSha;
  saveSession(harnessConfig, session);
  return rolled;
}

export type ParallelCookOutcome =
  | { type: "implemented"; stepId: string; stepIds: string[] }
  | { type: "blocked"; output: string }
  | { type: "no-ready-step" }
  | { type: "cancelled" }
  | { type: "merge-conflict"; stepId: string }
  | { type: "merge-recovery-failed"; stepId: string }
  | { type: "audit-fix"; stepId: string; scope: "child" | "parent" }
  | { type: "audit-invalid-output"; stepId: string; scope: "child" | "parent" }
  | { type: "audit-transport-exhausted"; stepId: string; scope: "child" | "parent" }
  | { type: "audit-rollback"; stepId: string; scope: "child" | "parent" }
  | { type: "transport-exhausted"; stepId: string; madeProgress: boolean }
  | { type: "cook-failed"; stepId: string; madeProgress: boolean };

export type Width1CookOutcome = ParallelCookOutcome;

type CookPreface =
  | { type: "cook-done"; stepId: string; childPath: string }
  | { type: "blocked"; output: string }
  | { type: "cancelled" }
  | { type: "transport-exhausted"; stepId: string }
  | { type: "cook-failed"; stepId: string; detail: string };

export async function ensureRankChildWorktree(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  stepId: string,
  deps: RankParallelDeps = {},
): Promise<ChildWorktreeRef> {
  return enqueueWorktreeOp(session.sessionId, async () => {
    const worktrees = deps.worktrees ?? defaultWorktreeLifecyclePorts;
    const ctx = buildWorktreeContext(sourceCheckout, harnessConfig, session);
    const child = worktrees.ensureChildWorktree(ctx, stepId);
    recordChildWorktreePath(session, stepId, child.path);
    saveSession(harnessConfig, session);
    return child;
  });
}

type CookSendOutcome =
  | { type: "blocked"; output: string }
  | { type: "cancelled" }
  | { type: "transport-exhausted"; stepId: string }
  | { type: "cook-failed"; stepId: string; detail: string }
  | { type: "send-done"; stepId: string; childPath: string };

async function runCookSendInChild(
  harnessConfig: GrillConfig,
  session: SessionState,
  stepId: string,
  childPath: string,
  childCook: CookPort,
  promptForStep: (stepId: string) => string,
  deps: RankParallelDeps,
  logLabel: "implement" | "fix",
): Promise<CookSendOutcome> {
  if (deps.isShutdownRequested?.()) {
    return { type: "cancelled" };
  }

  log(
    harnessConfig,
    session,
    `rank wave — ${logLabel === "implement" ? "cooking" : "fixing"} step ${stepId} in child worktree`,
  );

  if (logLabel === "implement") {
    const existingCommits = listChildStepCommits(
      childPath,
      parentBranchName(session.sessionId),
    );
    if (existingCommits.length > 0) {
      log(
        harnessConfig,
        session,
        `rank wave — step ${stepId} already has ${existingCommits.length} commit(s); skipping cook agent`,
      );
      await childCook.close();
      return { type: "send-done", stepId, childPath };
    }
  }

  try {
    const childHasImplementCommits = (): boolean => {
      if (logLabel !== "implement") {
        return false;
      }
      return (
        listChildStepCommits(childPath, parentBranchName(session.sessionId)).length > 0
      );
    };
    const sendResult = await runAgentPhaseCall(
      harnessConfig,
      session,
      `rank ${logLabel} ${stepId}`,
      (ctx) => {
        if (ctx.attempt > 1 && childHasImplementCommits()) {
          log(
            harnessConfig,
            session,
            `rank wave — step ${stepId} already has commits after transport stall; skipping cook agent`,
          );
          return Promise.resolve("");
        }
        const basePrompt = promptForStep(stepId);
        const resumed =
          ctx.attempt > 1
            ? wrapPromptWithTransportResume(
                basePrompt,
                buildDishTransportResumeBrief(harnessConfig, session.sessionId, {
                  role: "cook",
                  stepId,
                }),
              )
            : basePrompt;
        return childCook.send(resumed);
      },
      {
        recoverWith: () => {
          if (!childHasImplementCommits()) {
            return undefined;
          }
          log(
            harnessConfig,
            session,
            `rank wave — step ${stepId} already has commits; accepting after transport stall`,
          );
          return "";
        },
      },
    );
    if (sendResult.status === "transport-exhausted") {
      return { type: "transport-exhausted", stepId };
    }
    if (sendResult.status !== "ok") {
      return { type: "cook-failed", stepId, detail: sendResult.output };
    }
    if (sendResult.value.trimStart().startsWith("BLOCKED:")) {
      return { type: "blocked", output: sendResult.value };
    }
  } catch (err) {
    if (classifyFailure(err) === "provider-fatal") {
      failDishOnProviderFatal(
        harnessConfig,
        session,
        `rank ${logLabel} ${stepId}`,
        err,
      );
      throw err;
    }
    const detail = err instanceof Error ? err.message : String(err);
    await enqueueWorktreeOp(session.sessionId, async () => {
      appendRecoveryNotes(
        session,
        `Rank ${logLabel} failed for step "${stepId}": ${detail}`,
      );
      saveSession(harnessConfig, session);
    });
    return { type: "cook-failed", stepId, detail };
  } finally {
    await childCook.close();
  }

  if (deps.isShutdownRequested?.()) {
    return { type: "cancelled" };
  }

  return { type: "send-done", stepId, childPath };
}

function emitStepCommits(
  deps: RankParallelDeps,
  session: SessionState,
  stepId: string,
  childPath: string,
): void {
  if (!deps.onStepCommits) return;
  try {
    const commits = listChildStepCommits(childPath, parentBranchName(session.sessionId));
    if (commits.length > 0) {
      deps.onStepCommits(stepId, commits);
    }
  } catch {
  }
}

async function finalizeCookInChild(
  harnessConfig: GrillConfig,
  session: SessionState,
  stepId: string,
  childPath: string,
  logLabel: "implement" | "fix",
  deps: RankParallelDeps = {},
): Promise<CookPreface> {
  try {
    commitChildWorktreeIfDirty(childPath, stepId);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return enqueueWorktreeOp(session.sessionId, async () => {
      appendRecoveryNotes(
        session,
        `Rank child commit failed for step "${stepId}": ${detail}`,
      );
      saveSession(harnessConfig, session);
      return { type: "cook-failed" as const, stepId, detail };
    });
  }

  emitStepCommits(deps, session, stepId, childPath);

  return enqueueWorktreeOp(session.sessionId, async () => {
    recordCookedRankStep(session, stepId);
    saveSession(harnessConfig, session);
    return { type: "cook-done", stepId, childPath };
  });
}

function mapCookSendToPreface(sendOutcome: CookSendOutcome): CookPreface | null {
  if (sendOutcome.type === "send-done") {
    return null;
  }
  if (sendOutcome.type === "blocked") {
    return { type: "blocked", output: sendOutcome.output };
  }
  if (sendOutcome.type === "cancelled") {
    return { type: "cancelled" };
  }
  if (sendOutcome.type === "cook-failed") {
    return { type: "cook-failed", stepId: sendOutcome.stepId, detail: sendOutcome.detail };
  }
  return { type: "transport-exhausted", stepId: sendOutcome.stepId };
}

function mapCookPrefaceToOutcome(preface: CookPreface): ParallelCookOutcome | null {
  if (preface.type === "cook-done") {
    return null;
  }
  if (preface.type === "blocked") {
    return { type: "blocked", output: preface.output };
  }
  if (preface.type === "cancelled") {
    return { type: "cancelled" };
  }
  if (preface.type === "cook-failed") {
    return { type: "cook-failed", stepId: preface.stepId, madeProgress: false };
  }
  return { type: "transport-exhausted", stepId: preface.stepId, madeProgress: false };
}

function mapChildMergeOutcomeToWavePartialMergeInput(
  mergeOutcome: ChildMergeOutcome,
  stepIds: readonly string[],
): WavePartialMergeInput {
  return {
    kind: "outcome",
    outcome: mapChildMergeOutcomeToWavePartialMergeOutcome(mergeOutcome, stepIds),
  };
}

function mapChildMergeOutcomeToWavePartialMergeOutcome(
  mergeOutcome: ChildMergeOutcome,
  stepIds: readonly string[],
): WavePartialMergeOutcome {
  switch (mergeOutcome.type) {
    case "merged":
      return { type: "merged" };
    case "merge-conflict":
      return { type: "merge-conflict", stepId: mergeOutcome.stepId };
    case "merge-recovery-failed":
      return { type: "merge-recovery-failed", stepId: mergeOutcome.stepId };
    case "audit-fix":
      return {
        type: "audit-fix",
        stepId: mergeOutcome.stepId,
        scope: mergeOutcome.scope,
      };
    case "audit-invalid-output":
      return {
        type: "audit-invalid-output",
        stepId: mergeOutcome.stepId,
        scope: mergeOutcome.scope,
      };
    case "audit-transport-exhausted":
      return {
        type: "audit-transport-exhausted",
        stepId: mergeOutcome.stepId,
        scope: mergeOutcome.scope,
      };
    case "audit-rollback":
      return {
        type: "audit-rollback",
        stepId: mergeOutcome.stepId,
        scope: mergeOutcome.scope,
      };
  }
}

function isSalvageableCookEarlyOutcome(
  outcome: ParallelCookOutcome,
): outcome is Extract<
  ParallelCookOutcome,
  { type: "transport-exhausted" } | { type: "cook-failed" }
> {
  return outcome.type === "transport-exhausted" || outcome.type === "cook-failed";
}

async function salvageReadySiblingsAfterCookEarlyExit(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  waveStepIds: readonly string[],
  earlyOutcome: SalvageableCookEarlyOutcome,
  deps: RankParallelDeps,
): Promise<ParallelCookOutcome> {
  const mergedBefore = new Set(session.mergedRankStepIds ?? []);
  const readyToMerge = listStepsReadyToMerge(session, waveStepIds);
  let mergeInput: WavePartialMergeInput = { kind: "no-ready" };

  if (readyToMerge.length > 0) {
    const mergeOutcome = await runWaveMergeChain(
      sourceCheckout,
      harnessConfig,
      session,
      readyToMerge,
      deps,
    );
    mergeInput = mapChildMergeOutcomeToWavePartialMergeInput(mergeOutcome, readyToMerge);
  }

  const mergedThisIteration = (session.mergedRankStepIds ?? []).filter(
    (stepId) => !mergedBefore.has(stepId),
  );
  const decision = resolveWavePartialProgress({
    earlyOutcome,
    mergeInput,
    mergedThisIteration,
    stepsStillNeedingCook: listStepsNeedingCook(session, waveStepIds),
    stepsStillUnmerged: waveStepIds.filter(
      (stepId) => !(session.mergedRankStepIds ?? []).includes(stepId),
    ),
  });

  if (decision.type === "implemented") {
    const mergedStepIds = listMergedWaveStepIds(session, waveStepIds, decision.stepIds);
    setCurrentRankStepIds(session, mergedStepIds);
    setCurrentRankStep(session, mergedStepIds[0]);
    saveSession(harnessConfig, session);
  }
  return decision;
}

function listMergedWaveStepIds(
  session: SessionState,
  waveStepIds: readonly string[],
  fallback: readonly string[],
): string[] {
  const merged = new Set(session.mergedRankStepIds ?? []);
  const inWave = waveStepIds.filter((stepId) => merged.has(stepId));
  return inWave.length > 0 ? inWave : [...fallback];
}

function mapMergeOutcomeToCookOutcome(
  mergeOutcome: ChildMergeOutcome,
  stepIds: readonly string[],
): ParallelCookOutcome {
  switch (mergeOutcome.type) {
    case "merged":
      return {
        type: "implemented",
        stepId: stepIds[0] ?? "",
        stepIds: [...stepIds],
      };
    case "merge-conflict":
      return { type: "merge-conflict", stepId: mergeOutcome.stepId };
    case "merge-recovery-failed":
      return { type: "merge-recovery-failed", stepId: mergeOutcome.stepId };
    case "audit-fix":
      return {
        type: "audit-fix",
        stepId: mergeOutcome.stepId,
        scope: mergeOutcome.scope,
      };
    case "audit-invalid-output":
      return {
        type: "audit-invalid-output",
        stepId: mergeOutcome.stepId,
        scope: mergeOutcome.scope,
      };
    case "audit-transport-exhausted":
      return {
        type: "audit-transport-exhausted",
        stepId: mergeOutcome.stepId,
        scope: mergeOutcome.scope,
      };
    case "audit-rollback":
      return {
        type: "audit-rollback",
        stepId: mergeOutcome.stepId,
        scope: mergeOutcome.scope,
      };
  }
}

export function listStepsNeedingCook(
  session: SessionState,
  waveStepIds: readonly string[],
): string[] {
  const cooked = new Set(session.cookedRankStepIds ?? []);
  const reconciled = new Set(session.reconciledRankStepIds ?? []);
  const merged = new Set(session.mergedRankStepIds ?? []);
  return waveStepIds.filter(
    (stepId) => !cooked.has(stepId) && !reconciled.has(stepId) && !merged.has(stepId),
  );
}

export function listStepsReadyToMerge(
  session: SessionState,
  waveStepIds: readonly string[],
): string[] {
  const cooked = new Set(session.cookedRankStepIds ?? []);
  const reconciled = new Set(session.reconciledRankStepIds ?? []);
  const merged = new Set(session.mergedRankStepIds ?? []);
  const childPaths = session.childWorktreePaths ?? {};
  return waveStepIds.filter(
    (stepId) =>
      (cooked.has(stepId) || reconciled.has(stepId)) &&
      !merged.has(stepId) &&
      childPaths[stepId] !== undefined,
  );
}

async function reconcileCandidatesForCookBatch(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  childByStep: ReadonlyMap<string, { path: string }>,
  deps: RankParallelDeps,
): Promise<void> {
  const worktrees = deps.worktrees ?? defaultWorktreeLifecyclePorts;
  const ctx = buildWorktreeContext(sourceCheckout, harnessConfig, session);
  const parent = worktrees.ensureParentWorktree(ctx);

  await enqueueWorktreeOp(session.sessionId, async () => {
    for (const [stepId, { path }] of childByStep) {
      if (!worktreeHasGitMarker(path) || !worktreeHasGitMarker(parent.path)) {
        continue;
      }
      try {
        const alreadyReconciled = (session.reconciledRankStepIds ?? []).includes(stepId);
        const result = deliverChildCandidateWithDefaultGit(
          parent.path,
          parent.branch,
          path,
          stepId,
          alreadyReconciled,
        );
        if (result.kind === "reconciled") {
          recordReconciledRankStep(session, stepId);
          appendRecoveryNotes(session, formatCandidateRecoveryNote(stepId, result));
        }
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        appendRecoveryNotes(
          session,
          `Candidate reconcile failed for step "${stepId}": ${detail}`,
        );
      }
    }
    saveSession(harnessConfig, session);
  });
}

async function runParallelCooks(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  stepIds: readonly string[],
  createCook: (cwd: string, stepId: string) => CookPort,
  promptForStep: (stepId: string) => string,
  deps: RankParallelDeps,
  logLabel: "implement" | "fix",
): Promise<
  | { type: "all-done"; cookedStepIds: string[] }
  | { type: "early"; outcome: ParallelCookOutcome }
> {
  const cookedStepIds: string[] = [];

  if (stepIds.length === 0) {
    return { type: "all-done", cookedStepIds };
  }

  const childByStep = new Map<string, { path: string; cook: CookPort }>();
  for (const stepId of stepIds) {
    let child: ChildWorktreeRef;
    try {
      child = await ensureRankChildWorktree(
        sourceCheckout,
        harnessConfig,
        session,
        stepId,
        deps,
      );
    } catch (err) {
      if (err instanceof WorktreeBranchHeldError) {
        throw err;
      }
      const detail = err instanceof Error ? err.message : String(err);
      await enqueueWorktreeOp(session.sessionId, async () => {
        appendRecoveryNotes(
          session,
          `Rank child worktree ensure failed for step "${stepId}": ${detail}`,
        );
        saveSession(harnessConfig, session);
      });
      return { type: "early", outcome: { type: "cook-failed", stepId, madeProgress: false } };
    }
    if (deps.isShutdownRequested?.()) {
      return { type: "early", outcome: { type: "cancelled" } };
    }
    childByStep.set(stepId, { path: child.path, cook: createCook(child.path, stepId) });
  }

  const childEntries = [...childByStep.entries()];
  const sendSettled = await Promise.allSettled(
    childEntries.map(async ([stepId, { path, cook }]) => {
      try {
        return await runCookSendInChild(
          harnessConfig,
          session,
          stepId,
          path,
          cook,
          promptForStep,
          deps,
          logLabel,
        );
      } catch (err) {
        if (classifyFailure(err) === "provider-fatal") {
          throw err;
        }
        const detail = err instanceof Error ? err.message : String(err);
        await enqueueWorktreeOp(session.sessionId, async () => {
          appendRecoveryNotes(
            session,
            `Rank ${logLabel} failed for step "${stepId}": ${detail}`,
          );
          saveSession(harnessConfig, session);
        });
        return { type: "cook-failed" as const, stepId, detail };
      }
    }),
  );

  const sendOutcomes: CookSendOutcome[] = [];
  let firstProviderFatal: unknown;
  for (let index = 0; index < sendSettled.length; index++) {
    const settled = sendSettled[index]!;
    if (settled.status === "fulfilled") {
      sendOutcomes.push(settled.value);
      continue;
    }
    const reason: unknown = settled.reason;
    if (classifyFailure(reason) === "provider-fatal") {
      if (firstProviderFatal === undefined) {
        firstProviderFatal = reason;
      }
      continue;
    }
    const stepId = childEntries[index]![0];
    const detail = reason instanceof Error ? reason.message : String(reason);
    await enqueueWorktreeOp(session.sessionId, async () => {
      appendRecoveryNotes(
        session,
        `Rank ${logLabel} failed for step "${stepId}": ${detail}`,
      );
      saveSession(harnessConfig, session);
    });
    sendOutcomes.push({ type: "cook-failed", stepId, detail });
  }
  if (firstProviderFatal !== undefined) {
    throw firstProviderFatal;
  }

  const failedSendOutcomes = sendOutcomes.filter((sendOutcome) => sendOutcome.type !== "send-done");
  if (failedSendOutcomes.length > 0) {
    const failurePreface = mapCookSendToPreface(failedSendOutcomes[0]!)!;
    if (failurePreface.type === "transport-exhausted" || failurePreface.type === "cook-failed") {
      await Promise.all(
        sendOutcomes
          .filter(
            (sendOutcome): sendOutcome is Extract<CookSendOutcome, { type: "send-done" }> =>
              sendOutcome.type === "send-done",
          )
          .map((sendOutcome) =>
            finalizeCookInChild(
              harnessConfig,
              session,
              sendOutcome.stepId,
              sendOutcome.childPath,
              logLabel,
              deps,
            ),
          ),
      );
      const failedStepIds = new Set(
        sendOutcomes
          .filter(
            (
              sendOutcome,
            ): sendOutcome is Extract<
              CookSendOutcome,
              { type: "transport-exhausted" | "cook-failed" }
            > =>
              sendOutcome.type === "transport-exhausted" || sendOutcome.type === "cook-failed",
          )
          .map((sendOutcome) => sendOutcome.stepId),
      );
      const failedChildByStep = new Map(
        [...childByStep.entries()].filter(([stepId]) => failedStepIds.has(stepId)),
      );
      await reconcileCandidatesForCookBatch(
        sourceCheckout,
        harnessConfig,
        session,
        failedChildByStep,
        deps,
      );
    }
    return { type: "early", outcome: mapCookPrefaceToOutcome(failurePreface)! };
  }

  const finalizeOutcomes = await Promise.all(
    sendOutcomes.map(async (sendOutcome) => {
      if (sendOutcome.type !== "send-done") {
        return { type: "cancelled" as const };
      }
      return finalizeCookInChild(
        harnessConfig,
        session,
        sendOutcome.stepId,
        sendOutcome.childPath,
        logLabel,
        deps,
      );
    }),
  );

  for (const preface of finalizeOutcomes) {
    const early = mapCookPrefaceToOutcome(preface);
    if (early !== null) {
      if (preface.type === "cook-failed") {
        const failedChildByStep = new Map(
          [...childByStep.entries()].filter(([stepId]) => stepId === preface.stepId),
        );
        await reconcileCandidatesForCookBatch(
          sourceCheckout,
          harnessConfig,
          session,
          failedChildByStep,
          deps,
        );
      }
      return { type: "early", outcome: early };
    }
    if (preface.type !== "cook-done") {
      return { type: "early", outcome: { type: "cancelled" } };
    }
    cookedStepIds.push(preface.stepId);
  }

  return { type: "all-done", cookedStepIds };
}

async function runRankWave(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  waveStepIds: readonly string[],
  createCook: (cwd: string, stepId: string) => CookPort,
  promptForStep: (stepId: string) => string,
  deps: RankParallelDeps,
  logLabel: "implement" | "fix",
): Promise<ParallelCookOutcome> {
  setCurrentRankStepIds(session, waveStepIds);
  saveSession(harnessConfig, session);

  const needingCook =
    logLabel === "fix"
      ? session.currentRankId
        ? [session.currentRankId]
        : []
      : listStepsNeedingCook(session, waveStepIds);
  const cookResult = await runParallelCooks(
    sourceCheckout,
    harnessConfig,
    session,
    needingCook,
    createCook,
    promptForStep,
    deps,
    logLabel,
  );
  if (cookResult.type === "early") {
    if (isSalvageableCookEarlyOutcome(cookResult.outcome)) {
      return salvageReadySiblingsAfterCookEarlyExit(
        sourceCheckout,
        harnessConfig,
        session,
        waveStepIds,
        cookResult.outcome,
        deps,
      );
    }
    return cookResult.outcome;
  }

  const readyToMerge = listStepsReadyToMerge(session, waveStepIds);
  if (readyToMerge.length === 0) {
    const merged = new Set(session.mergedRankStepIds ?? []);
    const allWaveMerged =
      waveStepIds.length > 0 && waveStepIds.every((stepId) => merged.has(stepId));
    if (allWaveMerged) {
      const parentOutcome = await runParentAuditForWave(
        harnessConfig,
        session,
        waveStepIds,
        deps,
      );
      const outcome = mapMergeOutcomeToCookOutcome(parentOutcome, waveStepIds);
      if (outcome.type === "implemented") {
        const mergedStepIds = listMergedWaveStepIds(session, waveStepIds, outcome.stepIds);
        setCurrentRankStepIds(session, mergedStepIds);
        setCurrentRankStep(session, mergedStepIds[0]);
        saveSession(harnessConfig, session);
      }
      return outcome;
    }
    return { type: "no-ready-step" };
  }

  const mergeOutcome = await runWaveMergeChain(
    sourceCheckout,
    harnessConfig,
    session,
    readyToMerge,
    deps,
  );
  const outcome = mapMergeOutcomeToCookOutcome(mergeOutcome, readyToMerge);
  if (outcome.type === "implemented") {
    const mergedStepIds = listMergedWaveStepIds(session, waveStepIds, outcome.stepIds);
    setCurrentRankStepIds(session, mergedStepIds);
    setCurrentRankStep(session, mergedStepIds[0]);
    saveSession(harnessConfig, session);
  }
  return outcome;
}

export async function runParallelImplementRank(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  createCook: (cwd: string, stepId: string) => CookPort,
  promptForStep: (stepId: string) => string,
  deps: RankParallelDeps = {},
): Promise<ParallelCookOutcome> {
  const planMarkdown = readPlanMarkdown(harnessConfig, session);
  await scrubOrphanRankChildren(sourceCheckout, harnessConfig, session, deps);
  const wave = selectParallelReadyWave(planMarkdown, harnessConfig.maxParallelSteps);
  if (wave.length === 0) {
    return { type: "no-ready-step" };
  }

  session.phase = "rank";
  session.sliceIndex = wave[0]!.index;
  const waveStepIds = wave.map((step) => step.id);

  setCurrentRankStepIds(session, waveStepIds);
  clearCookedRankSteps(session, waveStepIds);
  clearReconciledRankSteps(session, waveStepIds);
  clearMergedRankSteps(session, waveStepIds);
  resetMergeAuditNotes(session);
  delete session.mergeAuditFixAttempts;
  delete session.parentAuditFixAttempts;
  saveSession(harnessConfig, session);

  return runRankWave(
    sourceCheckout,
    harnessConfig,
    session,
    waveStepIds,
    createCook,
    promptForStep,
    deps,
    "implement",
  );
}

export async function runParallelContinueRank(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  createCook: (cwd: string, stepId: string) => CookPort,
  promptForStep: (stepId: string) => string,
  deps: RankParallelDeps = {},
  logLabel: "implement" | "fix" = "implement",
): Promise<ParallelCookOutcome> {
  const waveStepIds = listActiveRankStepIds(session);
  if (waveStepIds.length === 0) {
    return { type: "no-ready-step" };
  }

  session.phase = "rank";
  return runRankWave(
    sourceCheckout,
    harnessConfig,
    session,
    waveStepIds,
    createCook,
    promptForStep,
    deps,
    logLabel,
  );
}

export async function runParallelFixRank(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  createCook: (cwd: string, stepId: string) => CookPort,
  fixPrompt: string,
  deps: RankParallelDeps = {},
): Promise<ParallelCookOutcome> {
  const stepId = session.currentRankId;
  if (!stepId) {
    return { type: "no-ready-step" };
  }

  session.phase = "rank";
  const waveStepIds = session.currentRankStepIds?.includes(stepId)
    ? [...session.currentRankStepIds]
    : [stepId];
  setCurrentRankStep(session, stepId);
  return runRankWave(
    sourceCheckout,
    harnessConfig,
    session,
    waveStepIds,
    createCook,
    () => fixPrompt,
    deps,
    "fix",
  );
}

export function clearParallelRankWave(session: SessionState): void {
  clearCurrentRankWave(session);
}
