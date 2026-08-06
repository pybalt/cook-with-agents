import {
  AgentBusyError,
  AgentNotFoundError,
  CursorAgentError,
} from "@cursor/sdk";
import { isNodeTransportFailure, isTransientSdkFailure } from "../../agents/is-node-transport-failure.js";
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
  if (/agent\b[^\n]*\bnot found/i.test(message)) return true;
  if (/\bnot found\b[^\n]*\bagent/i.test(message)) return true;
  if (/stale/i.test(message) && /agent|session/i.test(message)) return true;
  return false;
}

function isTransientServerError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  if (/\b429\b/.test(message)) return true;
  if (/rate\s*limit/i.test(message)) return true;
  if (/\b5(?:00|02|03|04)\b/.test(message)) return true;
  return false;
}

export function classifyProviderError(err: unknown): ProviderErrorClass {
  if (err instanceof RecoverableSessionError) {
    return "recoverable";
  }
  if (err instanceof ProviderFatalError) {
    return "fatal";
  }
  if (isAgentBusyError(err) || isStaleAgentError(err)) {
    return "recoverable";
  }
  if (isTransientServerError(err)) {
    return "recoverable";
  }
  if (isNodeTransportFailure(err) || isTransientSdkFailure(err)) {
    return "recoverable";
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

type AgentRunResultLike = {
  status?: string;
  result?: string | null;
  id?: string;
  error?: { message?: string; code?: string | number } | string;
};

export function formatAgentRunFailure(
  role: string,
  result: AgentRunResultLike,
  reason?: string,
): string {
  const parts: string[] = [`${role} run failed`];
  if (reason) {
    parts.push(reason);
  }
  if (result.status) {
    parts.push(`status=${result.status}`);
  }
  if (result.id) {
    parts.push(`id=${result.id}`);
  }
  if (result.result) {
    parts.push(result.result);
  }
  const errorDetail = result.error;
  if (typeof errorDetail === "string" && errorDetail) {
    parts.push(errorDetail);
  } else if (errorDetail && typeof errorDetail === "object") {
    if (errorDetail.message) {
      parts.push(errorDetail.message);
    }
    if (errorDetail.code !== undefined) {
      parts.push(`code=${String(errorDetail.code)}`);
    }
  }
  return parts.join(": ");
}

export function throwMappedAgentRunFailure(role: string, result: AgentRunResultLike): never {
  const message = formatAgentRunFailure(role, result);
  const err = new Error(message);
  if (isNodeTransportFailure(err) || isTransientSdkFailure(err)) {
    throw toRecoverableSessionError(err);
  }
  throw err;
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
