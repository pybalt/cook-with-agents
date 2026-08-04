import type { GrillConfig, SessionState } from "../types/types.js";
import { parsePlanDag } from "../dag/index.js";
import {
  appendRecoveryNotes,
  clearSessionRecovery,
  forgetExecutorAgentId,
  log,
  readPlanMarkdown,
  saveSession,
  sessionHasAcceptedRankWork,
  setSessionRecovery,
  writeReview,
} from "../kitchen/state.js";
import { finalizeDishTerminalState } from "../kitchen/service-summary.js";
import type { ParallelCookOutcome } from "./rank-parallel.js";
import { escalateTransportExhaustion } from "./transport-retry.js";

export type Width1CookHandle = "continue" | "stop" | "fix-on-child";

function extractBlockedLine(output: string): string {
  const trimmed = output.trimStart();
  if (!trimmed.startsWith("BLOCKED:")) {
    return "BLOCKED: (no reason given)";
  }
  return trimmed.split(/\r?\n/, 1)[0]!.trim();
}

function planFullyCooked(config: GrillConfig, session: SessionState): boolean {
  try {
    const steps = parsePlanDag(readPlanMarkdown(config, session));
    return steps.length > 0 && steps.every((step) => step.done);
  } catch {
    return false;
  }
}

function writeCookBlockedReview(
  config: GrillConfig,
  session: SessionState,
  output: string,
  phase: "implement" | "fix",
): void {
  const blockedLine = extractBlockedLine(output);
  writeReview(
    config,
    session,
    `## Cook BLOCKED (${phase})\n\n${blockedLine}\n`,
  );
}

function setMergeAuditRecovery(
  session: SessionState,
  scope: "child" | "parent",
  stepId: string,
  cause: "transport" | "invalid-agent-output",
): void {
  setSessionRecovery(session, {
    intent: scope === "child" ? "retry-child-audit" : "retry-parent-audit",
    cause,
    stepId,
    attempts: session.recovery?.attempts ?? 0,
    madeProgress: false,
  });
}

export function handleWidth1CookOutcome(
  config: GrillConfig,
  session: SessionState,
  outcome: ParallelCookOutcome,
  phase: "implement" | "fix",
): Width1CookHandle {
  switch (outcome.type) {
    case "blocked":
      writeCookBlockedReview(config, session, outcome.output, phase);
      session.phase = "failed";
      finalizeDishTerminalState(config, session);
      log(config, session, "grease fire on the line — cook yelled BLOCKED");
      return "stop";
    case "no-ready-step":
      if (planFullyCooked(config, session)) {
        if (!sessionHasAcceptedRankWork(session)) {
          appendRecoveryNotes(
            session,
            "Plan is fully checked but no rank work was executed — chef replan required",
          );
          setSessionRecovery(session, {
            intent: "replan",
            cause: "operational",
            attempts: 0,
            madeProgress: false,
          });
          session.phase = "recovery";
          saveSession(config, session);
          log(config, session, "all-[x] plan without executed work — recovery replan");
          return "stop";
        }
        log(config, session, "plan complete — proceeding to plating");
        return "continue";
      }
      session.phase = "failed";
      finalizeDishTerminalState(config, session);
      log(config, session, "no ready plan step for rank wave");
      return "stop";
    case "merge-conflict":
      session.phase = "fix";
      session.currentRankId = outcome.stepId;
      saveSession(config, session);
      log(
        config,
        session,
        `rank halted — merge-conflict on step ${outcome.stepId} — fix-on-child`,
      );
      return "fix-on-child";
    case "merge-recovery-failed":
      setSessionRecovery(session, {
        intent: "replan",
        cause: "infrastructure",
        stepId: outcome.stepId,
        attempts: 0,
        madeProgress: false,
      });
      session.phase = "recovery";
      saveSession(config, session);
      log(config, session, `rank halted — merge-recovery-failed on step ${outcome.stepId}`);
      return "stop";
    case "audit-fix":
      if (outcome.scope === "child") {
        session.phase = "fix";
        saveSession(config, session);
        log(
          config,
          session,
          `merge audit FIX on child for step ${outcome.stepId} — fix-on-child`,
        );
        return "fix-on-child";
      }
      setSessionRecovery(session, {
        intent: "fix-parent-audit",
        cause: "operational",
        stepId: outcome.stepId,
        attempts: 0,
        madeProgress: true,
      });
      session.phase = "recovery";
      saveSession(config, session);
      log(
        config,
        session,
        `merge audit FIX on parent for step ${outcome.stepId} — parent progress kept, children merged and removed`,
      );
      return "stop";
    case "audit-invalid-output":
      setMergeAuditRecovery(session, outcome.scope, outcome.stepId, "invalid-agent-output");
      session.phase = "recovery";
      saveSession(config, session);
      log(
        config,
        session,
        `merge audit invalid output on ${outcome.scope} for step ${outcome.stepId} — recovery`,
      );
      return "stop";
    case "audit-transport-exhausted":
      setMergeAuditRecovery(session, outcome.scope, outcome.stepId, "transport");
      session.phase = "recovery";
      saveSession(config, session);
      log(
        config,
        session,
        `merge audit transport exhausted on ${outcome.scope} for step ${outcome.stepId} — recovery`,
      );
      return "stop";
    case "audit-rollback":
      setSessionRecovery(session, {
        intent: "replan",
        cause: "operational",
        stepId: outcome.stepId,
        attempts: 0,
        madeProgress: false,
      });
      session.phase = "recovery";
      saveSession(config, session);
      log(config, session, `merge audit rollback on step ${outcome.stepId}`);
      return "stop";
    case "cancelled":
      appendRecoveryNotes(
        session,
        `Rank ${phase} cancelled by shutdown before merge; child worktree retained for resume`,
      );
      setSessionRecovery(session, {
        intent: "continue-rank",
        cause: "operational",
        stepId: session.currentRankId,
        attempts: 0,
        madeProgress: true,
      });
      session.phase = "recovery";
      saveSession(config, session);
      log(config, session, "shutdown interrupted rank cook — dish in recovery");
      return "stop";
    case "transport-exhausted":
      setSessionRecovery(session, {
        intent: "continue-rank",
        cause: "transport",
        stepId: outcome.stepId,
        attempts: session.recovery?.attempts ?? 0,
        madeProgress: outcome.madeProgress,
      });
      forgetExecutorAgentId(session, outcome.stepId);
      escalateTransportExhaustion(
        config,
        session,
        `rank ${phase} on step ${outcome.stepId}`,
        "continue-rank",
      );
      return "stop";
    case "cook-failed":
      appendRecoveryNotes(
        session,
        `Rank ${phase} failed on step "${outcome.stepId}"; child worktree retained for resume`,
      );
      setSessionRecovery(session, {
        intent: "continue-rank",
        cause: "infrastructure",
        stepId: outcome.stepId,
        attempts: session.recovery?.attempts ?? 0,
        madeProgress: outcome.madeProgress,
      });
      forgetExecutorAgentId(session, outcome.stepId);
      session.phase = "recovery";
      saveSession(config, session);
      log(config, session, `rank cook failed on step ${outcome.stepId} — dish in recovery`);
      return "stop";
    case "implemented":
      clearSessionRecovery(session);
      saveSession(config, session);
      return "continue";
  }
}

export function escalateMergeAuditFixAttempts(
  config: GrillConfig,
  session: SessionState,
  stepId: string,
): void {
  appendRecoveryNotes(
    session,
    `Merge audit fix attempts exhausted on child for step "${stepId}"; chef replan required`,
  );
  setSessionRecovery(session, {
    intent: "replan",
    cause: "operational",
    stepId,
    attempts: 0,
    madeProgress: false,
  });
  session.phase = "recovery";
  saveSession(config, session);
  log(config, session, `merge audit fix cap reached on step ${stepId} — recovery`);
}
