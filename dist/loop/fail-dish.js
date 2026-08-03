import { appendRecoveryNotes, saveSession } from "../kitchen/state.js";
import { finalizeDishTerminalState } from "../kitchen/service-summary.js";
import { classifyFailure } from "../agents/failure-taxonomy.js";
import { WorktreeBranchHeldError } from "../kitchen/worktrees/types.js";
export function failDishOnProviderFatal(config, session, phaseLabel, err) {
    const detail = err instanceof Error ? err.message : String(err);
    appendRecoveryNotes(session, `Provider fatal during ${phaseLabel}: ${detail}`);
    session.phase = "failed";
    finalizeDishTerminalState(config, session);
    saveSession(config, session);
}
export function failDishOnUnrecoverableRankError(config, session, phaseLabel, err) {
    if (err instanceof WorktreeBranchHeldError) {
        appendRecoveryNotes(session, `Cannot prepare worktree for ${phaseLabel}: ${err.message}`);
        session.phase = "failed";
        finalizeDishTerminalState(config, session);
        saveSession(config, session);
        return true;
    }
    if (classifyFailure(err) === "provider-fatal") {
        failDishOnProviderFatal(config, session, phaseLabel, err);
        return true;
    }
    return false;
}
//# sourceMappingURL=fail-dish.js.map