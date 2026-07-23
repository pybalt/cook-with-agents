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

export const WIDTH1_PARALLEL_LIMIT = 1;

export interface WorktreeLifecyclePorts {
  ensureParentWorktree(ctx: WorktreeContext): ParentWorktreeRef;
  ensureChildWorktree(ctx: WorktreeContext, stepId: string): ChildWorktreeRef;
  mergeChildIntoParent(ctx: WorktreeContext, stepId: string): void;
  removeChildWorktree(ctx: WorktreeContext, stepId: string): void;
}

export interface RankWidth1Deps {
  worktrees?: WorktreeLifecyclePorts;
  mergeAudit?: MergeAuditPorts;
  isShutdownRequested?: () => boolean;
}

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
  | { type: "audit-fix"; stepId: string; scope: "child" | "parent" }
  | { type: "audit-rollback"; stepId: string; scope: "child" | "parent" }
  | { type: "merge-conflict"; stepId: string; parentPath: string; childPath: string }
  | { type: "merge-recovery-failed"; stepId: string; detail: string };

function handleMergeRollbackRank(
  harnessConfig: GrillConfig,
  session: SessionState,
  ctx: WorktreeContext,
  stepId: string,
  scope: "child" | "parent",
): Width1MergeOutcome {
  const rollback = rollbackRankChildren(ctx, [stepId]);
  appendRecoveryNotes(
    session,
    `Merge audit ROLLBACK_RANK on ${scope} for step "${stepId}"; removed children: ${rollback.removedStepIds.join(", ") || "(none)"}`,
  );
  clearChildWorktreePath(session, stepId);
  setCurrentRankStep(session, undefined);
  saveSession(harnessConfig, session);
  log(harnessConfig, session, `merge audit rollback on step ${stepId}`);
  return { type: "audit-rollback", stepId, scope };
}

export async function runWidth1MergeChain(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  stepId: string,
  deps: RankWidth1Deps = {},
): Promise<Width1MergeOutcome> {
  const worktrees = deps.worktrees ?? defaultWorktreeLifecyclePorts;
  const mergeAudit = deps.mergeAudit ?? defaultMergeAuditPorts;
  const ctx = buildWorktreeContext(sourceCheckout, harnessConfig, session);

  const childAudit = await mergeAudit.runChildMergeAudit(stepId);
  if (childAudit.verdict === "ROLLBACK_RANK") {
    return handleMergeRollbackRank(harnessConfig, session, ctx, stepId, "child");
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

  const parentAudit = await mergeAudit.runParentMergeAudit(stepId);
  if (parentAudit.verdict === "ROLLBACK_RANK") {
    return handleMergeRollbackRank(harnessConfig, session, ctx, stepId, "parent");
  }
  if (!mergeAuditPassed(parentAudit)) {
    appendRecoveryNotes(
      session,
      `Merge audit FIX on parent for step "${stepId}"; child retained for repair`,
    );
    saveSession(harnessConfig, session);
    return { type: "audit-fix", stepId, scope: "parent" };
  }

  worktrees.removeChildWorktree(ctx, stepId);
  clearChildWorktreePath(session, stepId);
  return { type: "merged" };
}

export type Width1CookOutcome =
  | { type: "implemented"; stepId: string }
  | { type: "blocked"; output: string }
  | { type: "no-ready-step" }
  | { type: "cancelled" }
  | { type: "merge-conflict"; stepId: string }
  | { type: "merge-recovery-failed"; stepId: string }
  | { type: "audit-fix"; stepId: string; scope: "child" | "parent" }
  | { type: "audit-rollback"; stepId: string; scope: "child" | "parent" }
  | { type: "transport-exhausted"; stepId: string };

export async function ensureWidth1ChildWorktree(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  stepId: string,
  deps: RankWidth1Deps = {},
): Promise<ChildWorktreeRef> {
  const worktrees = deps.worktrees ?? defaultWorktreeLifecyclePorts;
  const ctx = buildWorktreeContext(sourceCheckout, harnessConfig, session);
  const child = worktrees.ensureChildWorktree(ctx, stepId);
  recordChildWorktreePath(session, stepId, child.path);
  setCurrentRankStep(session, stepId);
  saveSession(harnessConfig, session);
  return child;
}

async function runWidth1CookInChild(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  stepId: string,
  createCook: (cwd: string) => CookPort,
  prompt: string,
  deps: RankWidth1Deps,
  logLabel: "implement" | "fix",
): Promise<
  | { type: "cook-done"; childPath: string }
  | { type: "blocked"; output: string }
  | { type: "cancelled" }
  | { type: "transport-exhausted" }
> {
  const child = await ensureWidth1ChildWorktree(
    sourceCheckout,
    harnessConfig,
    session,
    stepId,
    deps,
  );

  if (deps.isShutdownRequested?.()) {
    return { type: "cancelled" };
  }

  log(
    harnessConfig,
    session,
    `rank width-1 — ${logLabel === "implement" ? "cooking" : "fixing"} step ${stepId} in child worktree`,
  );
  const childCook = createCook(child.path);
  try {
    const sendResult = await runWithTransportRetry(
      harnessConfig,
      session,
      `width-1 ${logLabel} ${stepId}`,
      () => childCook.send(prompt),
    );
    if (sendResult.status === "exhausted") {
      return { type: "transport-exhausted" };
    }
    if (/^\s*BLOCKED:/m.test(sendResult.value)) {
      return { type: "blocked", output: sendResult.value };
    }
  } finally {
    await childCook.close();
  }

  if (deps.isShutdownRequested?.()) {
    return { type: "cancelled" };
  }

  commitChildWorktreeIfDirty(child.path, stepId);
  return { type: "cook-done", childPath: child.path };
}

function mapCookPrefaceToOutcome(
  stepId: string,
  preface:
    | { type: "cook-done"; childPath: string }
    | { type: "blocked"; output: string }
    | { type: "cancelled" }
    | { type: "transport-exhausted" },
): Width1CookOutcome | null {
  if (preface.type === "cook-done") {
    return null;
  }
  if (preface.type === "blocked") {
    return { type: "blocked", output: preface.output };
  }
  if (preface.type === "cancelled") {
    return { type: "cancelled" };
  }
  return { type: "transport-exhausted", stepId };
}

export async function runWidth1ImplementRank(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
  session: SessionState,
  createCook: (cwd: string) => CookPort,
  implementPrompt: string,
  deps: RankWidth1Deps = {},
): Promise<Width1CookOutcome> {
  const planMarkdown = readPlanMarkdown(harnessConfig, session);
  const step = selectWidth1ReadyStep(planMarkdown);
  if (!step) {
    return { type: "no-ready-step" };
  }

  session.phase = "rank";
  session.sliceIndex = step.index;
  setCurrentRankStep(session, step.id);

  const cookPreface = await runWidth1CookInChild(
    sourceCheckout,
    harnessConfig,
    session,
    step.id,
    createCook,
    implementPrompt,
    deps,
    "implement",
  );
  const earlyOutcome = mapCookPrefaceToOutcome(step.id, cookPreface);
  if (earlyOutcome !== null) {
    return earlyOutcome;
  }
  if (cookPreface.type !== "cook-done") {
    return { type: "cancelled" };
  }

  const mergeOutcome = await runWidth1MergeChain(
    sourceCheckout,
    harnessConfig,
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
        harnessConfig,
        session,
        `merge conflict on step ${step.id} — child retained at ${cookPreface.childPath}`,
      );
      return { type: "merge-conflict", stepId: step.id };
    case "merge-recovery-failed":
      log(harnessConfig, session, `merge recovery failed on step ${step.id}`);
      return { type: "merge-recovery-failed", stepId: step.id };
    case "audit-fix":
      return { type: "audit-fix", stepId: step.id, scope: mergeOutcome.scope };
    case "audit-rollback":
      return { type: "audit-rollback", stepId: step.id, scope: mergeOutcome.scope };
  }
}

export async function runWidth1FixRank(
  sourceCheckout: string,
  harnessConfig: GrillConfig,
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
  const cookPreface = await runWidth1CookInChild(
    sourceCheckout,
    harnessConfig,
    session,
    stepId,
    createCook,
    fixPrompt,
    deps,
    "fix",
  );
  const earlyOutcome = mapCookPrefaceToOutcome(stepId, cookPreface);
  if (earlyOutcome !== null) {
    return earlyOutcome;
  }
  if (cookPreface.type !== "cook-done") {
    return { type: "cancelled" };
  }

  const mergeOutcome = await runWidth1MergeChain(
    sourceCheckout,
    harnessConfig,
    session,
    stepId,
    deps,
  );

  switch (mergeOutcome.type) {
    case "merged":
      return { type: "implemented", stepId };
    case "merge-conflict":
      log(
        harnessConfig,
        session,
        `merge conflict on step ${stepId} — child retained at ${cookPreface.childPath}`,
      );
      return { type: "merge-conflict", stepId };
    case "merge-recovery-failed":
      log(harnessConfig, session, `merge recovery failed on step ${stepId}`);
      return { type: "merge-recovery-failed", stepId };
    case "audit-fix":
      return { type: "audit-fix", stepId, scope: mergeOutcome.scope };
    case "audit-rollback":
      return { type: "audit-rollback", stepId, scope: mergeOutcome.scope };
  }
}

export function clearWidth1RankStep(session: SessionState): void {
  setCurrentRankStep(session, undefined);
}
