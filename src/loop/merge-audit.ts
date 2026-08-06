import type { AgentRunHooks } from "../agents/hooks.js";
import {
  buildMergeAcceptCommand,
  clearAcceptSignal,
  consumeMergeAcceptSignal,
  readAcceptSignal,
} from "../kitchen/accept-signal.js";
import { appendMergeAuditNotes, log, pathFor, saveSession } from "../kitchen/state.js";
import {
  childBranchName,
  parentBranchName,
} from "../kitchen/worktrees/index.js";
import {
  chefMergeAuditChildPrompt,
  chefMergeAuditParentPrompt,
  fill,
} from "../prompts/prompts.js";
import type { GrillConfig, SessionState } from "../types/types.js";
import type { LoopPorts } from "./loop-ports.js";
import { runAgentPhaseCall } from "./agent-phase.js";
import {
  buildDishTransportResumeBrief,
  wrapPromptWithTransportResume,
} from "../kitchen/transport-resume.js";
import {
  parseMergeVerdict,
  type MergeAuditPorts,
  type MergeAuditResult,
  type MergeVerdict,
} from "./merge-audit-stub.js";

const MERGE_AUDIT_FORMAT_REPROMPT_SUFFIX = [
  "",
  "Your previous response did not end with a valid MERGE: line.",
  "End your response with exactly one machine-readable line:",
  "MERGE: PASS",
  "MERGE: FIX",
  "MERGE: ROLLBACK_RANK",
].join("\n");

function sourceCheckoutForAccept(config: GrillConfig, session: SessionState): string {
  return session.sourceCheckoutPath ?? config.cwd;
}

function mergeAuditPromptVars(
  config: GrillConfig,
  session: SessionState,
  stepId: string,
  childWorktreePaths?: Record<string, string>,
): Record<string, string> {
  const id = session.sessionId;
  const childPaths = childWorktreePaths ?? session.childWorktreePaths;
  return {
    stepId,
    planPath: pathFor(config, id, "PLAN.md"),
    childWorktreePath: childPaths?.[stepId] ?? "(child worktree path not recorded)",
    parentWorktreePath: session.parentWorktreePath ?? config.cwd,
    childBranch: childBranchName(id, stepId),
    parentBranch: parentBranchName(id),
    acceptCommand: buildMergeAcceptCommand({
      sourceCheckout: sourceCheckoutForAccept(config, session),
      dishId: id,
      scope: "child",
      stepId,
    }),
  };
}

function mergeAuditParentPromptVars(
  config: GrillConfig,
  session: SessionState,
  stepIds: readonly string[],
  childWorktreePaths?: Record<string, string>,
): Record<string, string> {
  const id = session.sessionId;
  const childPaths = childWorktreePaths ?? session.childWorktreePaths;
  const stepIdList = stepIds.join(", ");
  const childWorktreePathList =
    stepIds.length === 0
      ? "(no child worktree paths recorded)"
      : stepIds
          .map(
            (stepId) =>
              `${stepId}: ${childPaths?.[stepId] ?? "(child worktree path not recorded)"}`,
          )
          .join("\n");
  return {
    stepId: stepIdList,
    stepIds: stepIdList,
    planPath: pathFor(config, id, "PLAN.md"),
    childWorktreePath: childWorktreePathList,
    parentWorktreePath: session.parentWorktreePath ?? config.cwd,
    parentBranch: parentBranchName(id),
    childBranch: stepIds.map((stepId) => childBranchName(id, stepId)).join(", "),
    acceptCommand: buildMergeAcceptCommand({
      sourceCheckout: sourceCheckoutForAccept(config, session),
      dishId: id,
      scope: "parent",
    }),
  };
}

function buildMergeAuditResult(scope: "child" | "parent", output: string): MergeAuditResult {
  const parsed = parseMergeVerdict(output);
  if (parsed === null) {
    return { status: "invalid-output", scope, output };
  }
  return { status: "verdict", verdict: parsed, scope, output };
}

function applyAcceptSignal(
  harnessConfig: GrillConfig,
  session: SessionState,
  scope: "child" | "parent",
  stepId: string | undefined,
  audit: MergeAuditResult,
): MergeAuditResult {
  if (audit.status === "verdict") {
    clearAcceptSignal(harnessConfig, session.sessionId);
    return audit;
  }
  const accepted = consumeMergeAcceptSignal(
    harnessConfig,
    session.sessionId,
    scope,
    stepId,
  );
  if (!accepted) {
    return audit;
  }
  const prior =
    audit.status === "transport-exhausted"
      ? "(chef reply missing or truncated)"
      : audit.output;
  const output = [
    prior,
    "",
    `## Accept signal`,
    `cook accept merge --scope ${accepted.scope}${
      accepted.stepId ? ` --step ${accepted.stepId}` : ""
    } → ${accepted.verdict}`,
    `MERGE: ${accepted.verdict}`,
  ].join("\n");
  log(
    harnessConfig,
    session,
    `merge audit ${scope}${stepId ? ` ${stepId}` : ""} — accept signal ${accepted.verdict}`,
  );
  return { status: "verdict", verdict: accepted.verdict as MergeVerdict, scope, output };
}

async function runMergeAuditWithFormatReprompt(
  harnessConfig: GrillConfig,
  session: SessionState,
  scope: "child" | "parent",
  stepId: string | undefined,
  phaseLabel: string,
  prompt: string,
  runChef: LoopPorts["runChef"],
  chefConfig: GrillConfig,
  hooks?: AgentRunHooks,
): Promise<MergeAuditResult> {
  const invoke = async (auditPrompt: string) =>
    runAgentPhaseCall(harnessConfig, session, phaseLabel, (ctx) => {
      const resumed =
        ctx.attempt > 1
          ? wrapPromptWithTransportResume(
              auditPrompt,
              buildDishTransportResumeBrief(harnessConfig, session.sessionId, { role: "chef" }),
            )
          : auditPrompt;
      return runChef(chefConfig, resumed, hooks);
    });

  const first = await invoke(prompt);
  if (first.status === "transport-exhausted") {
    return { status: "transport-exhausted", scope };
  }
  if (first.status !== "ok") {
    return { status: "invalid-output", scope, output: first.output };
  }

  const firstResult = buildMergeAuditResult(scope, first.value);
  if (firstResult.status !== "invalid-output") {
    return firstResult;
  }

  const pendingAccept = readAcceptSignal(harnessConfig, session.sessionId);
  if (
    pendingAccept?.kind === "merge" &&
    pendingAccept.scope === scope &&
    (scope === "parent" || pendingAccept.stepId === stepId)
  ) {
    return firstResult;
  }

  const reprompt = `${prompt}${MERGE_AUDIT_FORMAT_REPROMPT_SUFFIX}`;
  const second = await invoke(reprompt);
  if (second.status === "transport-exhausted") {
    return { status: "transport-exhausted", scope };
  }
  if (second.status !== "ok") {
    return { status: "invalid-output", scope, output: second.output };
  }

  return buildMergeAuditResult(scope, second.value);
}

export function createChefMergeAuditPorts(
  harnessConfig: GrillConfig,
  chefConfig: GrillConfig,
  session: SessionState,
  runChef: LoopPorts["runChef"],
  hooks?: AgentRunHooks,
): MergeAuditPorts {
  return {
    async runChildMergeAudit(stepId) {
      session.phase = "merge-audit";
      saveSession(harnessConfig, session);
      clearAcceptSignal(harnessConfig, session.sessionId);
      const prompt = fill(
        chefMergeAuditChildPrompt,
        mergeAuditPromptVars(harnessConfig, session, stepId),
      );
      const audit = await runMergeAuditWithFormatReprompt(
        harnessConfig,
        session,
        "child",
        stepId,
        `child merge audit ${stepId}`,
        prompt,
        runChef,
        chefConfig,
        hooks,
      );
      const resolved = applyAcceptSignal(harnessConfig, session, "child", stepId, audit);
      if (resolved.status !== "transport-exhausted") {
        appendMergeAuditNotes(session, `child:${stepId}`, resolved.output);
        saveSession(harnessConfig, session);
      }
      return resolved;
    },
    async runParentMergeAudit(stepIds, childWorktreePaths) {
      session.phase = "merge-audit";
      saveSession(harnessConfig, session);
      clearAcceptSignal(harnessConfig, session.sessionId);
      const waveStepIds = stepIds.length > 0 ? [...stepIds] : [""];
      const prompt = fill(
        chefMergeAuditParentPrompt,
        mergeAuditParentPromptVars(harnessConfig, session, waveStepIds, childWorktreePaths),
      );
      const audit = await runMergeAuditWithFormatReprompt(
        harnessConfig,
        session,
        "parent",
        undefined,
        `parent merge audit [${waveStepIds.join(", ")}]`,
        prompt,
        runChef,
        chefConfig,
        hooks,
      );
      const resolved = applyAcceptSignal(harnessConfig, session, "parent", undefined, audit);
      if (resolved.status !== "transport-exhausted") {
        appendMergeAuditNotes(session, `parent:${waveStepIds.join("+")}`, resolved.output);
        saveSession(harnessConfig, session);
      }
      return resolved;
    },
  };
}
