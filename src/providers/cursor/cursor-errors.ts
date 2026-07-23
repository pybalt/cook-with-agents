import {
  AgentBusyError,
  AgentNotFoundError,
  CursorAgentError,
} from "@cursor/sdk";
import { ProviderFatalError, RecoverableSessionError } from "../../agents/errors.js";

function isAgentBusyError(err: unknown): boolean {
  if (err instanceof AgentBusyError) return true;
  const message = err instanceof Error ? err.message : String(err);
  return /agent already has active run/i.test(message);
}

function isStaleAgentError(err: unknown): boolean {
  if (err instanceof AgentNotFoundError) return true;
  const message = err instanceof Error ? err.message : String(err);
  return /agent not found|not found|stale/i.test(message);
}

export function isRecoverableCursorError(err: unknown): boolean {
  if (err instanceof RecoverableSessionError) return true;
  return isAgentBusyError(err) || isStaleAgentError(err);
}

export function toRecoverableSessionError(err: unknown): RecoverableSessionError {
  if (err instanceof RecoverableSessionError) return err;
  const message = err instanceof Error ? err.message : String(err);
  return new RecoverableSessionError(message);
}

export function toChefStartupFatalError(err: unknown): Error {
  if (err instanceof ProviderFatalError) return err;
  if (err instanceof CursorAgentError) {
    return new ProviderFatalError(`chef startup failed: ${err.message}`);
  }
  return err instanceof Error ? err : new Error(String(err));
}

export function toCookResumeFatalError(err: unknown): Error {
  if (err instanceof ProviderFatalError) return err;
  if (err instanceof CursorAgentError) {
    return new ProviderFatalError(`cook resume failed: ${err.message}`);
  }
  return err instanceof Error ? err : new Error(String(err));
}

export function toCookFatalError(err: unknown): Error {
  if (err instanceof ProviderFatalError) return err;
  if (err instanceof RecoverableSessionError) return err;
  if (err instanceof CursorAgentError) {
    return new ProviderFatalError(err.message);
  }
  return err instanceof Error ? err : new Error(String(err));
}
