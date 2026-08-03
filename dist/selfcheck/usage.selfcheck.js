import { accumulateSessionUsage, extractUsage, formatUsageLine, } from "../types/usage.js";
function assert(condition, message) {
    if (!condition) {
        throw new Error(`usage selfcheck failed: ${message}`);
    }
}
function runUsageSelfcheck() {
    const withUsage = extractUsage({
        usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30, reasoningTokens: 5 },
    });
    assert(withUsage?.inputTokens === 10, "extractUsage should read inputTokens");
    assert(formatUsageLine("chef", withUsage) ===
        "chef usage: input=10 output=20 total=30 reasoning=5", "formatUsageLine should include token counts");
    const missing = extractUsage({ status: "finished" });
    assert(missing === undefined, "missing usage should be undefined");
    assert(formatUsageLine("cook", missing) === "cook usage: (usage unavailable)", "formatUsageLine should report unavailable usage");
    const accumulated = accumulateSessionUsage(undefined, "chef", {
        inputTokens: 1,
        outputTokens: 2,
        totalTokens: 3,
    });
    assert(accumulated.chef?.totalTokens === 3, "accumulate should store first snapshot");
    const summed = accumulateSessionUsage(accumulated, "chef", {
        inputTokens: 4,
        outputTokens: 5,
        totalTokens: 9,
    });
    assert(summed.chef?.totalTokens === 12, "accumulate should sum totals");
}
runUsageSelfcheck();
//# sourceMappingURL=usage.selfcheck.js.map