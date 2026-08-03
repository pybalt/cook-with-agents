import type { SessionState } from "../types/types.js";

export const REDACTED_SECRET = "[REDACTED]";

const SESSION_SECRET_FIELDS = ["apiKey", "api_key", "CURSOR_API_KEY"] as const;

export function redactSecrets(text: string, envApiKey?: string): string {
  let result = text;
  const apiKey = envApiKey ?? process.env.CURSOR_API_KEY;
  if (apiKey) {
    result = result.split(apiKey).join(REDACTED_SECRET);
  }

  result = result.replace(
    /\bCURSOR_API_KEY\s*=\s*(?:'[^']*'|"[^"]*"|[^\s]+)/gi,
    `CURSOR_API_KEY=${REDACTED_SECRET}`,
  );

  result = result.replace(
    /\b(apiKey|api_key)\s*=\s*(?:'[^']*'|"[^"]*"|[^\s,]+)/gi,
    `$1=${REDACTED_SECRET}`,
  );

  result = result.replace(
    /(["']?)(apiKey|api_key)\1\s*:\s*(['"])([^'"]*)\3/gi,
    `$1$2$1: $3${REDACTED_SECRET}$3`,
  );

  result = result.replace(
    /(["']?)(apiKey|api_key)\1\s*:\s*([^\s,}\]]+)/gi,
    `$1$2$1: ${REDACTED_SECRET}`,
  );

  return result;
}

export function serializeSessionState(session: SessionState): string {
  const copy = { ...session } as Record<string, unknown>;
  delete copy.executorAgentId;
  for (const field of SESSION_SECRET_FIELDS) {
    delete copy[field];
  }
  return JSON.stringify(copy, null, 2);
}
