import type { SessionState } from "../types/types.js";

export const REDACTED_SECRET = "[REDACTED]";

const SESSION_SECRET_FIELDS = ["apiKey", "api_key", "CURSOR_API_KEY"] as const;

const GITHUB_TOKEN_PATTERN = /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g;
const PASSWORD_ASSIGNMENT_PATTERN =
  /\b(?:password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*(?:'[^']*'|"[^"]*"|[^\s,}\]]+)/gi;
const PRIVATE_KEY_PATTERN = /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/g;
const COMMON_API_KEY_PATTERN =
  /\b(?:sk-[A-Za-z0-9_-]{10,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35})\b/g;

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

  result = result.replace(GITHUB_TOKEN_PATTERN, REDACTED_SECRET);
  result = result.replace(PASSWORD_ASSIGNMENT_PATTERN, (match) => {
    const separatorIndex = Math.max(match.indexOf(":"), match.indexOf("="));
    if (separatorIndex < 0) {
      return match;
    }
    return `${match.slice(0, separatorIndex + 1)} ${REDACTED_SECRET}`;
  });
  result = result.replace(PRIVATE_KEY_PATTERN, REDACTED_SECRET);
  result = result.replace(COMMON_API_KEY_PATTERN, REDACTED_SECRET);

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
