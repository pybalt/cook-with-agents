import { RecoverableSessionError } from "../agents/errors.js";
import { appendRecoveryNotes, log, saveSession, setSessionRecovery } from "../kitchen/state.js";
import type { GrillConfig, RecoveryIntent, SessionState } from "../types/types.js";

export type TransportRetryOutcome<T> =
  | { status: "ok"; value: T }
  | { status: "exhausted" };

export function transportBackoffMs(attempt: number): number {
  return Math.min(100 * 2 ** Math.max(attempt - 1, 0), 1000);
}

export async function runWithTransportRetry<T>(
  config: GrillConfig,
  session: SessionState,
  phaseLabel: string,
  fn: () => Promise<T>,
): Promise<TransportRetryOutcome<T>> {
  const budget = config.maxTransportRetries;
  let attempt = 0;

  while (true) {
    try {
      return { status: "ok", value: await fn() };
    } catch (err) {
      if (!(err instanceof RecoverableSessionError)) {
        throw err;
      }

      attempt += 1;
      appendRecoveryNotes(
        session,
        `Transport stall during ${phaseLabel} (attempt ${attempt}/${budget}): ${err.message}`,
      );
      saveSession(config, session);
      log(config, session, `transport stall — retrying ${phaseLabel} (${attempt}/${budget})`);

      if (attempt >= budget) {
        appendRecoveryNotes(
          session,
          `Transport retry budget exhausted for ${phaseLabel} after ${budget} attempts`,
        );
        saveSession(config, session);
        log(
          config,
          session,
          `transport retries exhausted for ${phaseLabel} — dish in recovery`,
        );
        return { status: "exhausted" };
      }

      await new Promise((resolve) => setTimeout(resolve, transportBackoffMs(attempt)));
    }
  }
}

export function escalateTransportExhaustion(
  config: GrillConfig,
  session: SessionState,
  phaseLabel: string,
  intent?: RecoveryIntent,
  options?: { stepId?: string; courseIndex?: number },
): void {
  if (intent !== undefined) {
    const existing = session.recovery;
    const sameFailure =
      existing !== undefined && existing.intent === intent && existing.cause === "transport";
    setSessionRecovery(session, {
      intent,
      cause: "transport",
      stepId: options?.stepId ?? existing?.stepId,
      courseIndex: options?.courseIndex ?? existing?.courseIndex,
      attempts: sameFailure ? existing.attempts + 1 : 1,
      madeProgress: sameFailure ? existing.madeProgress : false,
    });
  }
  session.phase = "recovery";
  saveSession(config, session);
  log(config, session, `recovery after transport exhaustion during ${phaseLabel}`);
}
