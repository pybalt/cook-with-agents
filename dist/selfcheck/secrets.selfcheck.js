import { REDACTED_SECRET, redactSecrets, serializeSessionState } from "../kitchen/secrets.js";
function assert(condition, message) {
    if (!condition) {
        throw new Error(`secrets selfcheck failed: ${message}`);
    }
}
const FAKE_KEY = "sk-fake-cursor-api-key-for-selfcheck";
function runSecretsSelfcheck() {
    const sample = [
        `CURSOR_API_KEY=${FAKE_KEY}`,
        `export CURSOR_API_KEY='${FAKE_KEY}'`,
        `{"apiKey":"${FAKE_KEY}"}`,
        `api_key=${FAKE_KEY}`,
        `leaked ${FAKE_KEY} value`,
    ].join("\n");
    const redacted = redactSecrets(sample, FAKE_KEY);
    assert(!redacted.includes(FAKE_KEY), "redactSecrets should remove raw key value");
    assert(redacted.includes(REDACTED_SECRET), "redactSecrets should leave placeholder");
    const session = {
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
    const serialized = serializeSessionState(withSecret);
    assert(!serialized.includes(FAKE_KEY), "serializeSessionState should exclude secret fields");
    assert(!serialized.includes('"apiKey"'), "serializeSessionState should not persist apiKey");
}
runSecretsSelfcheck();
//# sourceMappingURL=secrets.selfcheck.js.map