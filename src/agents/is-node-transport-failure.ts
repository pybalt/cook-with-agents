const TRANSPORT_CODES = new Set(["ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "EPIPE"]);

function readErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object" || !("code" in err)) {
    return undefined;
  }
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function readErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function messageLooksLikeTransport(message: string): boolean {
  return (
    /connecterror|connection reset|socket hang up|network error|aborted/i.test(message) ||
    /ECONNRESET|ETIMEDOUT|ECONNREFUSED|EPIPE/.test(message)
  );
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
    if (code !== undefined && TRANSPORT_CODES.has(code)) {
      return true;
    }

    if (messageLooksLikeTransport(readErrorMessage(current))) {
      return true;
    }

    if (typeof current === "object" && "cause" in current) {
      queue.push((current as { cause?: unknown }).cause);
    }
  }

  return false;
}
