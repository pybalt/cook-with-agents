import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { parsePlanDag, selectReadyRank, type PlanStep } from "../dag/index.js";
import {
  appendRecoveryNotes,
  clearChildWorktreePath,
  log,
  readPlanMarkdown,
  recordChildWorktreePath,
  saveSession,
  sessionDir,
  setCurrentRankStep,
  setParentWorktreePath,
} from "../kitchen/state.js";
import {
  ensureChildWorktree,
  ensureParentWorktree,
  mergeChildIntoParent,
  removeChildWorktree,
  WorktreeMergeConflictError,
  WorktreeMergeRecoveryError,
  type ChildWorktreeRef,
  type ParentWorktreeRef,
  type WorktreeContext,
} from "../kitchen/worktrees/index.js";
import type { GrillConfig, SessionState } from "../types/types.js";
import type { CookPort } from "./loop-ports.js";
import {
  mergeAuditPassed,
  stubChildMergeAudit,
  stubParentMergeAudit,
  type MergeAuditResult,
} from "./merge-audit-stub.js";

export const WIDTH1_PARALLEL_LIMIT = 1;

export interface WorktreeLifecyclePorts {
  ensureParentWorktree(ctx: WorktreeContext): ParentWorktreeRef;
  ensureChildWorktree(ctx: WorktreeContext, stepId: string): ChildWorktreeRef;
  mergeChildIntoParent(ctx: WorktreeContext, stepId: string): void;
  removeChildWorktree(ctx: WorktreeContext, stepId: string): void;
}

export interface MergeAuditPorts {
  runChildMergeAudit(stepId: string): MergeAuditResult;
  runParentMergeAudit(stepId: string): MergeAuditResult;
}

export interface RankWidth1Deps {
  worktrees?: WorktreeLifecyclePorts;
  mergeAudit?: MergeAuditPorts;
}

export const defaultWorktreeLifecyclePorts: WorktreeLifecyclePorts = {
  ensureParentWorktree,
  ensureChildWorktree,
  mergeChildIntoParent,
  removeChildWorktree,
};

export const defaultMergeAuditPorts: MergeAuditPorts = {
  runChildMergeAudit: stubChildMergeAudit,
  runParentMergeAudit: stubParentMergeAudit,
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

export function selectWidth1ReadyStep(
  planMarkdown: string,
  completedIds?: readonly string[],
): PlanStep | null {
  const steps = parsePlanDag(planMarkdown);
  const completed = completedIds ?? listCompletedStepIds(planMarkdown);
  const wave = selectReadyRank(steps, completed, WIDTH1_PARALLEL_LIMIT);
  return wave[0] ?? null;
}

export function openDishParentWorktree(
  sourceCheckout: string,
  config: GrillConfig,
  session: SessionState,
  deps: RankWidth1Deps = {},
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

export type Width1MergeOutcome =
  | { type: "merged" }
  | { type: "audit-failed"; stepId: string; scope: "child" | "parent" }
  | { type: "merge-conflict"; stepId: string; parentPath: string; childPath: string }
  | { type: "merge-recovery-failed"; stepId: string; detail: string };

export function runWidth1MergeChain(
  sourceCheckout: string,
  parentConfig: GrillConfig,
  session: SessionState,
  stepId: string,
  deps: RankWidth1Deps = {},
): Width1MergeOutcome {
  const worktrees = deps.worktrees ?? defaultWorktreeLifecyclePorts;
  const mergeAudit = deps.mergeAudit ?? defaultMergeAuditPorts;
  const ctx = buildWorktreeContext(sourceCheckout, parentConfig, session);

  const childAudit = mergeAudit.runChildMergeAudit(stepId);
  if (!mergeAuditPassed(childAudit)) {
    return { type: "audit-failed", stepId, scope: "child" };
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

  const parentAudit = mergeAudit.runParentMergeAudit(stepId);
  if (!mergeAuditPassed(parentAudit)) {
    return { type: "audit-failed", stepId, scope: "parent" };
  }

  worktrees.removeChildWorktree(ctx, stepId);
  clearChildWorktreePath(session, stepId);
  return { type: "merged" };
}

export type Width1CookOutcome =
  | { type: "implemented"; stepId: string }
  | { type: "blocked"; output: string }
  | { type: "no-ready-step" }
  | { type: "merge-conflict"; stepId: string }
  | { type: "merge-recovery-failed"; stepId: string }
  | { type: "audit-failed"; stepId: string; scope: "child" | "parent" };

export async function ensureWidth1ChildWorktree(
  sourceCheckout: string,
  parentConfig: GrillConfig,
  session: SessionState,
  stepId: string,
  deps: RankWidth1Deps = {},
): Promise<ChildWorktreeRef> {
  const worktrees = deps.worktrees ?? defaultWorktreeLifecyclePorts;
  const ctx = buildWorktreeContext(sourceCheckout, parentConfig, session);
  const child = worktrees.ensureChildWorktree(ctx, stepId);
  recordChildWorktreePath(session, stepId, child.path);
  setCurrentRankStep(session, stepId);
  saveSession(parentConfig, session);
  return child;
}

export async function runWidth1ImplementRank(
  sourceCheckout: string,
  parentConfig: GrillConfig,
  session: SessionState,
  createCook: (cwd: string) => CookPort,
  implementPrompt: string,
  deps: RankWidth1Deps = {},
): Promise<Width1CookOutcome> {
  const planMarkdown = readPlanMarkdown(parentConfig, session);
  const step = selectWidth1ReadyStep(planMarkdown);
  if (!step) {
    return { type: "no-ready-step" };
  }

  session.phase = "rank";
  session.sliceIndex = step.index;
  setCurrentRankStep(session, step.id);

  const child = await ensureWidth1ChildWorktree(
    sourceCheckout,
    parentConfig,
    session,
    step.id,
    deps,
  );

  log(parentConfig, session, `rank width-1 — cooking step ${step.id} in child worktree`);
  const childCook = createCook(child.path);
  try {
    const output = await childCook.send(implementPrompt);
    if (/^\s*BLOCKED:/m.test(output)) {
      return { type: "blocked", output };
    }
  } finally {
    await childCook.close();
  }

  const mergeOutcome = runWidth1MergeChain(
    sourceCheckout,
    parentConfig,
    session,
    step.id,
    deps,
  );

  switch (mergeOutcome.type) {
    case "merged":
      setCurrentRankStep(session, step.id);
      return { type: "implemented", stepId: step.id };
    case "merge-conflict":
      log(
        parentConfig,
        session,
        `merge conflict on step ${step.id} — child retained at ${child.path}`,
      );
      return { type: "merge-conflict", stepId: step.id };
    case "merge-recovery-failed":
      log(parentConfig, session, `merge recovery failed on step ${step.id}`);
      return { type: "merge-recovery-failed", stepId: step.id };
    case "audit-failed":
      return { type: "audit-failed", stepId: step.id, scope: mergeOutcome.scope };
  }
}

export async function runWidth1FixRank(
  sourceCheckout: string,
  parentConfig: GrillConfig,
  session: SessionState,
  createCook: (cwd: string) => CookPort,
  fixPrompt: string,
  deps: RankWidth1Deps = {},
): Promise<Width1CookOutcome> {
  const stepId = session.currentRankId;
  if (!stepId) {
    return { type: "no-ready-step" };
  }

  session.phase = "rank";
  const child = await ensureWidth1ChildWorktree(
    sourceCheckout,
    parentConfig,
    session,
    stepId,
    deps,
  );

  log(parentConfig, session, `rank width-1 — fixing step ${stepId} in child worktree`);
  const childCook = createCook(child.path);
  try {
    const output = await childCook.send(fixPrompt);
    if (/^\s*BLOCKED:/m.test(output)) {
      return { type: "blocked", output };
    }
  } finally {
    await childCook.close();
  }

  const mergeOutcome = runWidth1MergeChain(
    sourceCheckout,
    parentConfig,
    session,
    stepId,
    deps,
  );

  switch (mergeOutcome.type) {
    case "merged":
      return { type: "implemented", stepId };
    case "merge-conflict":
      log(
        parentConfig,
        session,
        `merge conflict on step ${stepId} — child retained at ${child.path}`,
      );
      return { type: "merge-conflict", stepId };
    case "merge-recovery-failed":
      log(parentConfig, session, `merge recovery failed on step ${stepId}`);
      return { type: "merge-recovery-failed", stepId };
    case "audit-failed":
      return { type: "audit-failed", stepId, scope: mergeOutcome.scope };
  }
}

export function clearWidth1RankStep(session: SessionState): void {
  setCurrentRankStep(session, undefined);
}
