const TRANSPORT_CODES = new Set(["ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "EPIPE", "ENOTFOUND", "EAI_AGAIN"]);

const TRANSIENT_GRPC_CODES = new Set([2, 4, 8, 10, 13, 14]);

function readErrorCode(err: unknown): string | number | undefined {
  if (!err || typeof err !== "object" || !("code" in err)) {
    return undefined;
  }
  const code = (err as { code?: unknown }).code;
  if (typeof code === "string" || typeof code === "number") {
    return code;
  }
  return undefined;
}

function readErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function messageLooksLikeTransport(message: string): boolean {
  return (
    /connecterror|connection reset|socket hang up|network error|aborted|econnreset|etimedout|econnrefused|epipe/i.test(
      message,
    ) || /unavailable|deadline exceeded|resource exhausted/i.test(message)
  );
}

function messageLooksLikeTransientSdk(message: string): boolean {
  return (
    /unable to open database file/i.test(message) ||
    /\bsqlite\b/i.test(message) ||
    /\[internal\]/i.test(message) ||
    /internal\s+error/i.test(message) ||
    /database is locked/i.test(message) ||
    /disk i\/o error/i.test(message)
  );
}

export function isTransientSdkFailure(err: unknown): boolean {
  const queue: unknown[] = [err];
  const seen = new Set<unknown>();

  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined || current === null) {
      continue;
    }
    if (seen.has(current)) {
      continue;
    }
    seen.add(current);

    const message = readErrorMessage(current);
    if (messageLooksLikeTransientSdk(message)) {
      return true;
    }

    if (typeof current === "object" && "cause" in current) {
      queue.push((current as { cause?: unknown }).cause);
    }
  }

  return false;
}

export function isNodeTransportFailure(err: unknown): boolean {
  const queue: unknown[] = [err];
  const seen = new Set<unknown>();

  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined || current === null) {
      continue;
    }
    if (seen.has(current)) {
      continue;
    }
    seen.add(current);

    const code = readErrorCode(current);
    if (typeof code === "string" && TRANSPORT_CODES.has(code)) {
      return true;
    }
    if (typeof code === "number" && TRANSIENT_GRPC_CODES.has(code)) {
      return true;
    }

    const message = readErrorMessage(current);
    if (messageLooksLikeTransport(message) || messageLooksLikeTransientSdk(message)) {
      return true;
    }

    if (typeof current === "object" && "cause" in current) {
      queue.push((current as { cause?: unknown }).cause);
    }
  }

  return false;
}
