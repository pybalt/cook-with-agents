import type { GrillConfig, SessionState } from "../types/types.js";
import { classifyFailure } from "../agents/failure-taxonomy.js";
import { commitWorktreeIfDirty } from "../kitchen/worktrees/child-commit.js";
import {
  appendRecoveryNotes,
  forgetParentExecutorAgentId,
  log,
  saveSession,
  setSessionRecovery,
  writeReview,
} from "../kitchen/state.js";
import { finalizeDishTerminalState } from "../kitchen/service-summary.js";
import type { CookPort } from "./loop-ports.js";
import { escalateTransportExhaustion } from "./transport-retry.js";
import { runAgentPhaseCall } from "./agent-phase.js";
import { failDishOnProviderFatal } from "./fail-dish.js";
import {
  buildDishTransportResumeBrief,
  wrapPromptWithTransportResume,
} from "../kitchen/transport-resume.js";

export type ParentReviewFixOutcome =
  | { type: "fixed" }
  | { type: "blocked"; output: string }
  | { type: "cancelled" }
  | { type: "transport-exhausted" }
  | { type: "cook-failed"; detail: string }
  | { type: "provider-fatal" };

function extractBlockedLine(output: string): string {
  const trimmed = output.trimStart();
  if (!trimmed.startsWith("BLOCKED:")) {
    return "BLOCKED: (no reason given)";
  }
  return trimmed.split(/\r?\n/, 1)[0]!.trim();
}

function parentAuditFixIntent(
  session: SessionState,
): "fix-parent-audit" | "fix-on-parent" {
  if (
    session.recovery?.intent === "fix-parent-audit" ||
    session.phase === "merge-audit"
  ) {
    return "fix-parent-audit";
  }
  return "fix-on-parent";
}

export async function runParentReviewFix(
  harnessConfig: GrillConfig,
  session: SessionState,
  parentCook: CookPort,
  fixPrompt: string,
  deps: { isShutdownRequested?: () => boolean } = {},
): Promise<ParentReviewFixOutcome> {
  if (deps.isShutdownRequested?.()) {
    return { type: "cancelled" };
  }

  const parentPath = session.parentWorktreePath;
  if (!parentPath) {
    return { type: "cook-failed", detail: "review fix requires parentWorktreePath" };
  }

  log(harnessConfig, session, "fixing review issues on parent worktree");

  try {
    const sendResult = await runAgentPhaseCall(
      harnessConfig,
      session,
      "parent review fix",
      (ctx) => {
        const resumed =
          ctx.attempt > 1
            ? wrapPromptWithTransportResume(
                fixPrompt,
                buildDishTransportResumeBrief(harnessConfig, session.sessionId, {
                  role: "cook",
                }),
              )
            : fixPrompt;
        return parentCook.send(resumed);
      },
    );
    if (sendResult.status === "transport-exhausted") {
      return { type: "transport-exhausted" };
    }
    if (sendResult.status !== "ok") {
      return { type: "cook-failed", detail: sendResult.output };
    }
    if (sendResult.value.trimStart().startsWith("BLOCKED:")) {
      return { type: "blocked", output: sendResult.value };
    }
  } catch (err) {
    if (classifyFailure(err) === "provider-fatal") {
      failDishOnProviderFatal(harnessConfig, session, "parent review fix", err);
      return { type: "provider-fatal" };
    }
    const detail = err instanceof Error ? err.message : String(err);
    appendRecoveryNotes(
      session,
      `Parent review fix failed: ${detail}`,
    );
    saveSession(harnessConfig, session);
    return { type: "cook-failed", detail };
  }

  if (deps.isShutdownRequested?.()) {
    return { type: "cancelled" };
  }

  try {
    commitWorktreeIfDirty(parentPath, `cook: review fix slice ${session.sliceIndex}`);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    appendRecoveryNotes(session, `Parent review fix commit failed: ${detail}`);
    saveSession(harnessConfig, session);
    return { type: "cook-failed", detail };
  }

  return { type: "fixed" };
}

export function handleParentReviewFixOutcome(
  config: GrillConfig,
  session: SessionState,
  outcome: ParentReviewFixOutcome,
): "continue" | "stop" {
  switch (outcome.type) {
    case "fixed":
      saveSession(config, session);
      return "continue";
    case "blocked": {
      const blockedLine = extractBlockedLine(outcome.output);
      writeReview(
        config,
        session,
        `## Cook BLOCKED (review fix)\n\n${blockedLine}\n`,
      );
      session.phase = "failed";
      finalizeDishTerminalState(config, session);
      saveSession(config, session);
      log(config, session, "grease fire on the line — cook yelled BLOCKED");
      return "stop";
    }
    case "cancelled":
      appendRecoveryNotes(
        session,
        "Parent review fix cancelled by shutdown",
      );
      setSessionRecovery(session, {
        intent: parentAuditFixIntent(session),
        cause: "operational",
        stepId: session.recovery?.stepId,
        attempts: 0,
        madeProgress: false,
      });
      session.phase = "recovery";
      saveSession(config, session);
      log(config, session, "shutdown interrupted parent review fix — dish in recovery");
      return "stop";
    case "transport-exhausted":
      forgetParentExecutorAgentId(session);
      setSessionRecovery(session, {
        intent: parentAuditFixIntent(session),
        cause: "transport",
        stepId: session.recovery?.stepId,
        attempts: session.recovery?.attempts ?? 0,
        madeProgress: false,
      });
      escalateTransportExhaustion(config, session, "parent review fix", parentAuditFixIntent(session));
      return "stop";
    case "cook-failed":
      setSessionRecovery(session, {
        intent: parentAuditFixIntent(session),
        cause: "infrastructure",
        stepId: session.recovery?.stepId,
        attempts: 0,
        madeProgress: false,
      });
      session.phase = "recovery";
      saveSession(config, session);
      log(config, session, "parent review fix failed — dish in recovery");
      return "stop";
    case "provider-fatal":
      return "stop";
  }
}
