import { RecoverableSessionError } from "../agents/errors.js";
import { appendRecoveryNotes, log, saveSession, setSessionRecovery } from "../kitchen/state.js";
export function transportBackoffMs(attempt) {
    return Math.min(100 * 2 ** Math.max(attempt - 1, 0), 1000);
}
export async function runWithTransportRetry(config, session, phaseLabel, fn) {
    const budget = config.maxTransportRetries;
    let attempt = 0;
    while (true) {
        try {
            return { status: "ok", value: await fn() };
        }
        catch (err) {
            if (!(err instanceof RecoverableSessionError)) {
                throw err;
            }
            attempt += 1;
            appendRecoveryNotes(session, `Transport stall during ${phaseLabel} (attempt ${attempt}/${budget}): ${err.message}`);
            saveSession(config, session);
            log(config, session, `transport stall — retrying ${phaseLabel} (${attempt}/${budget})`);
            if (attempt >= budget) {
                appendRecoveryNotes(session, `Transport retry budget exhausted for ${phaseLabel} after ${budget} attempts`);
                saveSession(config, session);
                log(config, session, `transport retries exhausted for ${phaseLabel} — dish in recovery`);
                return { status: "exhausted" };
            }
            await new Promise((resolve) => setTimeout(resolve, transportBackoffMs(attempt)));
        }
    }
}
export function escalateTransportExhaustion(config, session, phaseLabel, intent, options) {
    if (intent !== undefined && session.recovery === undefined) {
        setSessionRecovery(session, {
            intent,
            cause: "transport",
            stepId: options?.stepId,
            courseIndex: options?.courseIndex,
            attempts: 0,
            madeProgress: false,
        });
    }
    session.phase = "recovery";
    saveSession(config, session);
    log(config, session, `recovery after transport exhaustion during ${phaseLabel}`);
}
//# sourceMappingURL=transport-retry.js.map