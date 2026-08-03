export function extractUsage(result) {
    if (!result || typeof result !== "object")
        return undefined;
    const usage = result.usage;
    if (!usage || typeof usage !== "object")
        return undefined;
    const candidate = usage;
    if (typeof candidate.inputTokens !== "number" ||
        typeof candidate.outputTokens !== "number" ||
        typeof candidate.totalTokens !== "number") {
        return undefined;
    }
    return {
        inputTokens: candidate.inputTokens,
        outputTokens: candidate.outputTokens,
        totalTokens: candidate.totalTokens,
        reasoningTokens: typeof candidate.reasoningTokens === "number" ? candidate.reasoningTokens : undefined,
    };
}
export function formatUsageLine(role, usage) {
    if (!usage) {
        return `${role} usage: (usage unavailable)`;
    }
    const parts = [
        `input=${usage.inputTokens}`,
        `output=${usage.outputTokens}`,
        `total=${usage.totalTokens}`,
    ];
    if (usage.reasoningTokens !== undefined) {
        parts.push(`reasoning=${usage.reasoningTokens}`);
    }
    return `${role} usage: ${parts.join(" ")}`;
}
export function accumulateSessionUsage(current, role, usage) {
    const prev = current?.[role];
    return {
        ...current,
        [role]: {
            inputTokens: (prev?.inputTokens ?? 0) + usage.inputTokens,
            outputTokens: (prev?.outputTokens ?? 0) + usage.outputTokens,
            totalTokens: (prev?.totalTokens ?? 0) + usage.totalTokens,
            reasoningTokens: (prev?.reasoningTokens ?? 0) + (usage.reasoningTokens ?? 0) || undefined,
        },
    };
}
//# sourceMappingURL=usage.js.map