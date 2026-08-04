import { REDACTED_SECRET, redactSecrets, serializeSessionState } from "../kitchen/secrets.js";
import type { SessionState } from "../types/types.js";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`secrets selfcheck failed: ${message}`);
  }
}

const FAKE_KEY = "sk-fake-cursor-api-key-for-selfcheck";

function runSecretsSelfcheck(): void {
  const sample = [
    `CURSOR_API_KEY=${FAKE_KEY}`,
    `export CURSOR_API_KEY='${FAKE_KEY}'`,
    `{"apiKey":"${FAKE_KEY}"}`,
    `api_key=${FAKE_KEY}`,
    `leaked ${FAKE_KEY} value`,
    "ghp_1234567890123456789012345678901234567890",
    "github_pat_11ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnop",
    "password=super-secret-value",
    "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg\n-----END PRIVATE KEY-----",
    "sk-proj-abcdefghijklmnopqrstuvwxyz1234567890",
  ].join("\n");

  const redacted = redactSecrets(sample, FAKE_KEY);
  assert(!redacted.includes(FAKE_KEY), "redactSecrets should remove raw key value");
  assert(!redacted.includes("ghp_1234567890123456789012345678901234567890"), "redactSecrets should remove GitHub token");
  assert(!redacted.includes("super-secret-value"), "redactSecrets should remove password assignment");
  assert(!redacted.includes("BEGIN PRIVATE KEY"), "redactSecrets should remove private key block");
  assert(!redacted.includes("sk-proj-abcdefghijklmnopqrstuvwxyz1234567890"), "redactSecrets should remove common API key");
  assert(redacted.includes(REDACTED_SECRET), "redactSecrets should leave placeholder");

  const session: SessionState = {
    sessionId: "20260101T000000Z-aaaa",
    spec: "test",
    phase: "plan",
    iteration: 0,
    sliceIndex: 0,
    fixAttempts: 0,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const withSecret = { ...session, apiKey: FAKE_KEY, CURSOR_API_KEY: FAKE_KEY };
  const serialized = serializeSessionState(withSecret as SessionState & { apiKey: string });
  assert(!serialized.includes(FAKE_KEY), "serializeSessionState should exclude secret fields");
  assert(!serialized.includes('"apiKey"'), "serializeSessionState should not persist apiKey");
}

runSecretsSelfcheck();
