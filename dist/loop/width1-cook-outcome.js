import { appendRecoveryNotes, forgetExecutorAgentId, log, saveSession, setSessionRecovery, writeReview, } from "../kitchen/state.js";
import { finalizeDishTerminalState } from "../kitchen/service-summary.js";
import { escalateTransportExhaustion } from "./transport-retry.js";
function extractBlockedLine(output) {
    const match = output.match(/^\s*(BLOCKED:.*)$/m);
    return match?.[1]?.trim() ?? "BLOCKED: (no reason given)";
}
function writeCookBlockedReview(config, session, output, phase) {
    const blockedLine = extractBlockedLine(output);
    writeReview(config, session, `## Cook BLOCKED (${phase})\n\n${blockedLine}\n`);
}
function setMergeAuditRecovery(session, scope, stepId, cause) {
    setSessionRecovery(session, {
        intent: scope === "child" ? "retry-child-audit" : "retry-parent-audit",
        cause,
        stepId,
        attempts: session.recovery?.attempts ?? 0,
        madeProgress: false,
    });
}
export function handleWidth1CookOutcome(config, session, outcome, phase) {
    switch (outcome.type) {
        case "blocked":
            writeCookBlockedReview(config, session, outcome.output, phase);
            session.phase = "failed";
            finalizeDishTerminalState(config, session);
            log(config, session, "grease fire on the line — cook yelled BLOCKED");
            return "stop";
        case "no-ready-step":
            session.phase = "failed";
            finalizeDishTerminalState(config, session);
            log(config, session, "no ready plan step for rank wave");
            return "stop";
        case "merge-conflict":
        case "merge-recovery-failed":
            session.phase = "recovery";
            saveSession(config, session);
            log(config, session, `rank halted — ${outcome.type} on step ${outcome.stepId}`);
            return "stop";
        case "audit-fix":
            if (outcome.scope === "child") {
                session.phase = "fix";
                saveSession(config, session);
                log(config, session, `merge audit FIX on child for step ${outcome.stepId} — fix-on-child`);
                return "fix-on-child";
            }
            session.phase = "recovery";
            saveSession(config, session);
            log(config, session, `merge audit FIX on parent for step ${outcome.stepId} — parent progress kept, children merged and removed`);
            return "stop";
        case "audit-invalid-output":
            setMergeAuditRecovery(session, outcome.scope, outcome.stepId, "invalid-agent-output");
            session.phase = "recovery";
            saveSession(config, session);
            log(config, session, `merge audit invalid output on ${outcome.scope} for step ${outcome.stepId} — recovery`);
            return "stop";
        case "audit-transport-exhausted":
            setMergeAuditRecovery(session, outcome.scope, outcome.stepId, "transport");
            session.phase = "recovery";
            saveSession(config, session);
            log(config, session, `merge audit transport exhausted on ${outcome.scope} for step ${outcome.stepId} — recovery`);
            return "stop";
        case "audit-rollback":
            session.phase = "recovery";
            saveSession(config, session);
            log(config, session, `merge audit rollback on step ${outcome.stepId}`);
            return "stop";
        case "cancelled":
            appendRecoveryNotes(session, `Rank ${phase} cancelled by shutdown before merge; child worktree retained for resume`);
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
            escalateTransportExhaustion(config, session, `rank ${phase} on step ${outcome.stepId}`, "continue-rank");
            return "stop";
        case "cook-failed":
            appendRecoveryNotes(session, `Rank ${phase} failed on step "${outcome.stepId}"; child worktree retained for resume`);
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
            saveSession(config, session);
            return "continue";
    }
}
export function escalateMergeAuditFixAttempts(config, session, stepId) {
    appendRecoveryNotes(session, `Merge audit fix attempts exhausted on child for step "${stepId}"; chef replan required`);
    session.phase = "recovery";
    saveSession(config, session);
    log(config, session, `merge audit fix cap reached on step ${stepId} — recovery`);
}
//# sourceMappingURL=width1-cook-outcome.js.map