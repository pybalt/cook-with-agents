import {
  InfrastructureError,
  InvalidAgentOutputError,
  ProviderFatalError,
  RecoverableSessionError,
} from "./errors.js";
import { isNodeTransportFailure } from "./is-node-transport-failure.js";

export type FailureClass =
  | "transport"
  | "provider-fatal"
  | "invalid-agent-output"
  | "operational"
  | "infrastructure";

export function classifyFailure(err: unknown): FailureClass {
  if (err instanceof RecoverableSessionError) {
    return "transport";
  }
  if (err instanceof ProviderFatalError) {
    return "provider-fatal";
  }
  if (err instanceof InvalidAgentOutputError) {
    return "invalid-agent-output";
  }
  if (err instanceof InfrastructureError) {
    return "infrastructure";
  }
  if (isNodeTransportFailure(err)) {
    return "transport";
  }
  return "operational";
}
