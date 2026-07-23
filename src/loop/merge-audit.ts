import type { AgentRunHooks } from "../agents/hooks.js";
import { appendMergeAuditNotes, saveSession } from "../kitchen/state.js";
import { childBranchName, parentBranchName } from "../kitchen/worktrees/index.js";
import {
  chefMergeAuditChildPrompt,
  chefMergeAuditParentPrompt,
  fill,
} from "../prompts/prompts.js";
import type { GrillConfig, SessionState } from "../types/types.js";
import type { LoopPorts } from "./loop-ports.js";
import { runWithTransportRetry } from "./transport-retry.js";
import {
  parseMergeVerdict,
  type MergeAuditPorts,
  type MergeAuditResult,
} from "./merge-audit-stub.js";

function mergeAuditPromptVars(
  config: GrillConfig,
  session: SessionState,
  stepId: string,
): Record<string, string> {
  const id = session.sessionId;
  return {
    stepId,
    planPath: `${config.kitchenDir}/dishes/${id}/PLAN.md`,
    childWorktreePath: session.childWorktreePaths?.[stepId] ?? "(child worktree path not recorded)",
    parentWorktreePath: session.parentWorktreePath ?? config.cwd,
    childBranch: childBranchName(id, stepId),
    parentBranch: parentBranchName(id),
  };
}

function buildMergeAuditResult(scope: "child" | "parent", output: string): MergeAuditResult {
  const parsed = parseMergeVerdict(output);
  return {
    verdict: parsed ?? "FIX",
    output,
    parsed: parsed !== null,
    scope,
  };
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
      const prompt = fill(
        chefMergeAuditChildPrompt,
        mergeAuditPromptVars(harnessConfig, session, stepId),
      );
      const result = await runWithTransportRetry(
        harnessConfig,
        session,
        `child merge audit ${stepId}`,
        () => runChef(chefConfig, prompt, hooks),
      );
      if (result.status === "exhausted") {
        return {
          verdict: "FIX",
          output: "Transport exhausted during child merge audit",
          parsed: false,
          scope: "child",
        };
      }
      const audit = buildMergeAuditResult("child", result.value);
      appendMergeAuditNotes(session, `child:${stepId}`, audit.output);
      saveSession(harnessConfig, session);
      return audit;
    },
    async runParentMergeAudit(stepId) {
      session.phase = "merge-audit";
      saveSession(harnessConfig, session);
      const prompt = fill(
        chefMergeAuditParentPrompt,
        mergeAuditPromptVars(harnessConfig, session, stepId),
      );
      const result = await runWithTransportRetry(
        harnessConfig,
        session,
        `parent merge audit ${stepId}`,
        () => runChef(chefConfig, prompt, hooks),
      );
      if (result.status === "exhausted") {
        return {
          verdict: "FIX",
          output: "Transport exhausted during parent merge audit",
          parsed: false,
          scope: "parent",
        };
      }
      const audit = buildMergeAuditResult("parent", result.value);
      appendMergeAuditNotes(session, `parent:${stepId}`, audit.output);
      saveSession(harnessConfig, session);
      return audit;
    },
  };
}
