import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { parsePlanDag, selectReadyRank, type PlanStep } from "../dag/index.js";
import {
  appendRecoveryNotes,
  clearChildWorktreePath,
  clearCurrentRankWave,
  log,
  readPlanMarkdown,
  recordChildWorktreePath,
  recordCookedRankStep,
  saveSession,
  sessionDir,
  setCurrentRankStep,
  setCurrentRankStepIds,
  setParentWorktreePath,
} from "../kitchen/state.js";
import {
  ensureChildWorktree,
  ensureParentWorktree,
  mergeChildIntoParent,
  removeChildWorktree,
  rollbackRankChildren,
  commitChildWorktreeIfDirty,
  WorktreeMergeConflictError,
  WorktreeMergeRecoveryError,
  type ChildWorktreeRef,
  type ParentWorktreeRef,
  type WorktreeContext,
} from "../kitchen/worktrees/index.js";
import type { GrillConfig, SessionState } from "../types/types.js";
import type { CookPort } from "./loop-ports.js";
import {
  defaultMergeAuditPorts,
  mergeAuditPassed,
  type MergeAuditPorts,
} from "./merge-audit-stub.js";
import { runWithTransportRetry } from "./transport-retry.js";

export type { MergeAuditPorts } from "./merge-audit-stub.js";
export { defaultMergeAuditPorts } from "./merge-audit-stub.js";

export interface WorktreeLifecyclePorts {
  ensureParentWorktree(ctx: WorktreeContext): ParentWorktreeRef;
  ensureChildWorktree(ctx: WorktreeContext, stepId: string): ChildWorktreeRef;
  mergeChildIntoParent(ctx: WorktreeContext, stepId: string): void;
  removeChildWorktree(ctx: WorktreeContext, stepId: string): void;
}

export interface RankParallelDeps {
  worktrees?: WorktreeLifecyclePorts;
  mergeAudit?: MergeAuditPorts;
  isShutdownRequested?: () => boolean;
}

export type RankWidth1Deps = RankParallelDeps;

export const defaultWorktreeLifecyclePorts: WorktreeLifecyclePorts = {
  ensureParentWorktree,
  ensureChildWorktree,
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

export function removeOrphanRankChildren(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  stepIds: readonly string[],
  deps: RankParallelDeps = {},
): string[] {
  if (stepIds.length === 0) {
    return [];
  }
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
}

export function openDishParentWorktree(
  sourceCheckout: string,
  config: GrillConfig,
  session: SessionState,
  deps: RankParallelDeps = {},
): string {
  if (session.parentWorktreePath && existsSync(session.parentWorktreePath)) {
    return session.parentWorktreePath;
  }

  const worktrees = deps.worktrees ?? defaultWorktreeLifecyclePorts;
  const ctx = buildWorktreeContext(sourceCheckout, config, session);
  const parent = worktrees.ensureParentWorktree(ctx);
  setParentWorktreePath(session, parent.path);
  saveSession(config, session);
  return parent.path;
}

export type ChildMergeOutcome =
  | { type: "merged" }
  | { type: "audit-fix"; stepId: string; scope: "child" | "parent" }
  | { type: "audit-rollback"; stepId: string; scope: "child" | "parent" }
  | { type: "merge-conflict"; stepId: string; parentPath: string; childPath: string }
  | { type: "merge-recovery-failed"; stepId: string; detail: string };

export type WaveMergeOutcome = ChildMergeOutcome;

function handleMergeRollbackRank(
  harnessConfig: GrillConfig,
  session: SessionState,
  ctx: WorktreeContext,
  stepIds: readonly string[],
  triggerStepId: string,
  scope: "child" | "parent",
): ChildMergeOutcome {
  const rollback = rollbackRankChildren(ctx, stepIds);
  appendRecoveryNotes(
    session,
    `Merge audit ROLLBACK_RANK on ${scope} for step "${triggerStepId}"; removed children: ${rollback.removedStepIds.join(", ") || "(none)"}`,
  );
  for (const stepId of rollback.removedStepIds) {
    clearChildWorktreePath(session, stepId);
  }
  clearCurrentRankWave(session);
  saveSession(harnessConfig, session);
  log(harnessConfig, session, `merge audit rollback on step ${triggerStepId}`);
  return { type: "audit-rollback", stepId: triggerStepId, scope };
}

async function runChildAuditAndMerge(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  stepId: string,
  deps: RankParallelDeps,
): Promise<ChildMergeOutcome> {
  const worktrees = deps.worktrees ?? defaultWorktreeLifecyclePorts;
  const mergeAudit = deps.mergeAudit ?? defaultMergeAuditPorts;
  const ctx = buildWorktreeContext(sourceCheckout, harnessConfig, session);

  const childAudit = await mergeAudit.runChildMergeAudit(stepId);
  if (childAudit.verdict === "ROLLBACK_RANK") {
    const activeIds = listActiveRankStepIds(session);
    return handleMergeRollbackRank(
      harnessConfig,
      session,
      ctx,
      activeIds.length > 0 ? activeIds : [stepId],
      stepId,
      "child",
    );
  }
  if (!mergeAuditPassed(childAudit)) {
    appendRecoveryNotes(
      session,
      childAudit.parsed === false
        ? `Merge audit unparseable verdict on child for step "${stepId}"; child worktree retained for fix-on-child`
        : `Merge audit FIX on child for step "${stepId}"; child worktree retained for fix-on-child`,
    );
    setCurrentRankStep(session, stepId);
    saveSession(harnessConfig, session);
    return { type: "audit-fix", stepId, scope: "child" };
  }

  try {
    worktrees.mergeChildIntoParent(ctx, stepId);
  } catch (err) {
    if (err instanceof WorktreeMergeConflictError) {
      const childPath = session.childWorktreePaths?.[stepId] ?? "";
      appendRecoveryNotes(
        session,
        `Merge conflict on step "${stepId}"; parent restored clean; child retained at ${childPath}`,
      );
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

function removeMergedChildren(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  stepIds: readonly string[],
  deps: RankParallelDeps,
): void {
  const worktrees = deps.worktrees ?? defaultWorktreeLifecyclePorts;
  const ctx = buildWorktreeContext(sourceCheckout, harnessConfig, session);
  for (const stepId of stepIds) {
    worktrees.removeChildWorktree(ctx, stepId);
    clearChildWorktreePath(session, stepId);
  }
}

export async function runChildMergeForStep(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  stepId: string,
  deps: RankParallelDeps = {},
): Promise<ChildMergeOutcome> {
  const outcome = await runChildAuditAndMerge(
    sourceCheckout,
    harnessConfig,
    session,
    stepId,
    deps,
  );
  if (outcome.type !== "merged") {
    return outcome;
  }
  removeMergedChildren(sourceCheckout, harnessConfig, session, [stepId], deps);
  return { type: "merged" };
}

export async function runSerializedChildMerges(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  stepIds: readonly string[],
  deps: RankParallelDeps = {},
): Promise<ChildMergeOutcome> {
  const mergedStepIds: string[] = [];
  for (const stepId of stepIds) {
    const outcome = await runChildAuditAndMerge(
      sourceCheckout,
      harnessConfig,
      session,
      stepId,
      deps,
    );
    if (outcome.type !== "merged") {
      if (mergedStepIds.length > 0) {
        removeMergedChildren(
          sourceCheckout,
          harnessConfig,
          session,
          mergedStepIds,
          deps,
        );
      }
      return outcome;
    }
    mergedStepIds.push(stepId);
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
  const mergeAudit = deps.mergeAudit ?? defaultMergeAuditPorts;
  const childOutcome = await runSerializedChildMerges(
    sourceCheckout,
    harnessConfig,
    session,
    stepIds,
    deps,
  );
  if (childOutcome.type !== "merged") {
    return childOutcome;
  }

  const waveRepresentative = stepIds[0] ?? "";
  const parentAudit = await mergeAudit.runParentMergeAudit(waveRepresentative);
  if (parentAudit.verdict === "ROLLBACK_RANK") {
    const ctx = buildWorktreeContext(sourceCheckout, harnessConfig, session);
    const activeIds = listActiveRankStepIds(session);
    return handleMergeRollbackRank(
      harnessConfig,
      session,
      ctx,
      activeIds.length > 0 ? activeIds : stepIds,
      waveRepresentative,
      "parent",
    );
  }
  if (!mergeAuditPassed(parentAudit)) {
    appendRecoveryNotes(
      session,
      `Merge audit FIX on parent for wave [${stepIds.join(", ")}]; children retained for repair`,
    );
    saveSession(harnessConfig, session);
    return { type: "audit-fix", stepId: waveRepresentative, scope: "parent" };
  }

  removeMergedChildren(sourceCheckout, harnessConfig, session, stepIds, deps);
  return { type: "merged" };
}

export type ParallelCookOutcome =
  | { type: "implemented"; stepId: string; stepIds: string[] }
  | { type: "blocked"; output: string }
  | { type: "no-ready-step" }
  | { type: "cancelled" }
  | { type: "merge-conflict"; stepId: string }
  | { type: "merge-recovery-failed"; stepId: string }
  | { type: "audit-fix"; stepId: string; scope: "child" | "parent" }
  | { type: "audit-rollback"; stepId: string; scope: "child" | "parent" }
  | { type: "transport-exhausted"; stepId: string }
  | { type: "cook-failed"; stepId: string };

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
  const worktrees = deps.worktrees ?? defaultWorktreeLifecyclePorts;
  const ctx = buildWorktreeContext(sourceCheckout, harnessConfig, session);
  const child = worktrees.ensureChildWorktree(ctx, stepId);
  recordChildWorktreePath(session, stepId, child.path);
  saveSession(harnessConfig, session);
  return child;
}

async function runCookInChild(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  stepId: string,
  createCook: (cwd: string, stepId: string) => CookPort,
  promptForStep: (stepId: string) => string,
  deps: RankParallelDeps,
  logLabel: "implement" | "fix",
): Promise<CookPreface> {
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
    const detail = err instanceof Error ? err.message : String(err);
    appendRecoveryNotes(
      session,
      `Rank child worktree ensure failed for step "${stepId}": ${detail}`,
    );
    saveSession(harnessConfig, session);
    return { type: "cook-failed", stepId, detail };
  }

  if (deps.isShutdownRequested?.()) {
    return { type: "cancelled" };
  }

  log(
    harnessConfig,
    session,
    `rank wave — ${logLabel === "implement" ? "cooking" : "fixing"} step ${stepId} in child worktree`,
  );
  const childCook = createCook(child.path, stepId);
  try {
    const sendResult = await runWithTransportRetry(
      harnessConfig,
      session,
      `rank ${logLabel} ${stepId}`,
      () => childCook.send(promptForStep(stepId)),
    );
    if (sendResult.status === "exhausted") {
      return { type: "transport-exhausted", stepId };
    }
    if (/^\s*BLOCKED:/m.test(sendResult.value)) {
      return { type: "blocked", output: sendResult.value };
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    appendRecoveryNotes(
      session,
      `Rank ${logLabel} failed for step "${stepId}": ${detail}`,
    );
    saveSession(harnessConfig, session);
    return { type: "cook-failed", stepId, detail };
  } finally {
    await childCook.close();
  }

  if (deps.isShutdownRequested?.()) {
    return { type: "cancelled" };
  }

  try {
    commitChildWorktreeIfDirty(child.path, stepId);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    appendRecoveryNotes(
      session,
      `Rank child commit failed for step "${stepId}": ${detail}`,
    );
    saveSession(harnessConfig, session);
    return { type: "cook-failed", stepId, detail };
  }

  recordCookedRankStep(session, stepId);
  saveSession(harnessConfig, session);
  return { type: "cook-done", stepId, childPath: child.path };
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
    return { type: "cook-failed", stepId: preface.stepId };
  }
  return { type: "transport-exhausted", stepId: preface.stepId };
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
    case "audit-rollback":
      return {
        type: "audit-rollback",
        stepId: mergeOutcome.stepId,
        scope: mergeOutcome.scope,
      };
  }
}

function listStepsNeedingCook(
  session: SessionState,
  waveStepIds: readonly string[],
): string[] {
  const cooked = new Set(session.cookedRankStepIds ?? []);
  return waveStepIds.filter((stepId) => !cooked.has(stepId));
}

function listStepsReadyToMerge(
  session: SessionState,
  waveStepIds: readonly string[],
): string[] {
  const cooked = new Set(session.cookedRankStepIds ?? []);
  return waveStepIds.filter((stepId) => cooked.has(stepId));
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

  if (stepIds.length === 1) {
    const preface = await runCookInChild(
      sourceCheckout,
      harnessConfig,
      session,
      stepIds[0]!,
      createCook,
      promptForStep,
      deps,
      logLabel,
    );
    const early = mapCookPrefaceToOutcome(preface);
    if (early !== null) {
      return { type: "early", outcome: early };
    }
    if (preface.type !== "cook-done") {
      return { type: "early", outcome: { type: "cancelled" } };
    }
    cookedStepIds.push(preface.stepId);
    return { type: "all-done", cookedStepIds };
  }

  const results = await Promise.all(
    stepIds.map(async (stepId) => {
      try {
        return await runCookInChild(
          sourceCheckout,
          harnessConfig,
          session,
          stepId,
          createCook,
          promptForStep,
          deps,
          logLabel,
        );
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        appendRecoveryNotes(
          session,
          `Rank ${logLabel} failed for step "${stepId}": ${detail}`,
        );
        saveSession(harnessConfig, session);
        return { type: "cook-failed" as const, stepId, detail };
      }
    }),
  );

  for (const preface of results) {
    const early = mapCookPrefaceToOutcome(preface);
    if (early !== null) {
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
    return cookResult.outcome;
  }

  const readyToMerge = listStepsReadyToMerge(session, waveStepIds);
  if (readyToMerge.length === 0) {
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
    setCurrentRankStepIds(session, waveStepIds);
    if (waveStepIds.length === 1) {
      setCurrentRankStep(session, waveStepIds[0]);
    }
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
  const wave = selectParallelReadyWave(planMarkdown, harnessConfig.maxParallelSteps);
  if (wave.length === 0) {
    return { type: "no-ready-step" };
  }

  session.phase = "rank";
  session.sliceIndex = wave[0]!.index;
  const waveStepIds = wave.map((step) => step.id);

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
