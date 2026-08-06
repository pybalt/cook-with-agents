import { RecoverableSessionError } from "../agents/errors.js";
import { appendRecoveryNotes, log, saveSession, setSessionRecovery } from "../kitchen/state.js";
import type { GrillConfig, RecoveryIntent, SessionState } from "../types/types.js";

export type TransportRetryOutcome<T> =
  | { status: "ok"; value: T }
  | { status: "exhausted" };

export interface TransportRetryContext {
  attempt: number;
}

export const TRANSPORT_BACKOFF_BASE_MS = 1000;
export const TRANSPORT_BACKOFF_CAP_MS = 60_000;

export function transportBackoffBaseMs(attempt: number): number {
  const exp = Math.max(attempt - 1, 0);
  return Math.min(TRANSPORT_BACKOFF_BASE_MS * 2 ** exp, TRANSPORT_BACKOFF_CAP_MS);
}

export function transportBackoffMs(
  attempt: number,
  options?: { jitter?: boolean },
): number {
  const base = transportBackoffBaseMs(attempt);
  if (options?.jitter === false) {
    return base;
  }
  const floor = Math.floor(base * 0.5);
  return floor + Math.floor(Math.random() * (base - floor + 1));
}

export function transportRetryBudgetLabel(budget: number, attempt: number): string {
  return budget > 0 ? `${attempt}/${budget}` : `${attempt}/∞`;
}

export interface TransportRetryOptions<T> {
  recoverWith?: () => T | undefined;
}

export async function runWithTransportRetry<T>(
  config: GrillConfig,
  session: SessionState,
  phaseLabel: string,
  fn: (ctx: TransportRetryContext) => Promise<T>,
  options?: TransportRetryOptions<T>,
): Promise<TransportRetryOutcome<T>> {
  const budget = config.maxTransportRetries;
  let attempt = 0;

  while (true) {
    attempt += 1;
    try {
      return { status: "ok", value: await fn({ attempt }) };
    } catch (err) {
      if (!(err instanceof RecoverableSessionError)) {
        throw err;
      }

      const recovered = options?.recoverWith?.();
      if (recovered !== undefined) {
        log(
          config,
          session,
          `transport stall — accepting recovered outcome for ${phaseLabel} (${transportRetryBudgetLabel(budget, attempt)})`,
        );
        return { status: "ok", value: recovered };
      }

      if (budget > 0 && attempt >= budget) {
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

      const delayMs = transportBackoffMs(attempt);
      log(
        config,
        session,
        `transport stall — retrying ${phaseLabel} (${transportRetryBudgetLabel(budget, attempt)}) in ${delayMs}ms`,
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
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
