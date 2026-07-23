import {
  AgentBusyError,
  AgentNotFoundError,
  CursorAgentError,
} from "@cursor/sdk";
import { isNodeTransportFailure } from "../../agents/is-node-transport-failure.js";
import { ProviderFatalError, RecoverableSessionError } from "../../agents/errors.js";

export type ProviderErrorClass = "recoverable" | "fatal";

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

export function classifyProviderError(err: unknown): ProviderErrorClass {
  if (err instanceof RecoverableSessionError) {
    return "recoverable";
  }
  if (isAgentBusyError(err) || isStaleAgentError(err)) {
    return "recoverable";
  }
  if (isNodeTransportFailure(err)) {
    return "recoverable";
  }
  if (err instanceof ProviderFatalError) {
    return "fatal";
  }
  if (err instanceof CursorAgentError) {
    return "fatal";
  }
  return "fatal";
}

export function isRecoverableCursorError(err: unknown): boolean {
  return classifyProviderError(err) === "recoverable";
}

export function toRecoverableSessionError(err: unknown): RecoverableSessionError {
  if (err instanceof RecoverableSessionError) return err;
  const message = err instanceof Error ? err.message : String(err);
  return new RecoverableSessionError(message);
}

export function toProviderStartupFatalError(err: unknown, role: string): Error {
  if (err instanceof ProviderFatalError) return err;
  if (err instanceof CursorAgentError) {
    return new ProviderFatalError(`${role} startup failed: ${err.message}`);
  }
  return err instanceof Error ? err : new Error(String(err));
}

export function toChefStartupFatalError(err: unknown): Error {
  return toProviderStartupFatalError(err, "chef");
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
