export function parseMergeVerdict(text) {
    const matches = [...text.matchAll(/^\s*MERGE:\s*(PASS|FIX|ROLLBACK_RANK)\b/gim)];
    if (matches.length === 0) {
        return null;
    }
    return matches[matches.length - 1][1].toUpperCase();
}
export function mergeAuditPassed(result) {
    return result.status === "verdict" && result.verdict === "PASS";
}
export function mergeAuditVerdictResult(verdict, scope, output) {
    return { status: "verdict", verdict, scope, output };
}
export function mergeAuditInvalidOutputResult(scope, output) {
    return { status: "invalid-output", scope, output };
}
export function mergeAuditTransportExhaustedResult(scope) {
    return { status: "transport-exhausted", scope };
}
export function mergeAuditOutput(result) {
    return result.status === "transport-exhausted" ? undefined : result.output;
}
export function stubChildMergeAudit(stepId) {
    return Promise.resolve({
        status: "verdict",
        verdict: "PASS",
        output: `## Child merge audit (stub)\n\nStep: ${stepId}\n\nMERGE: PASS`,
        scope: "child",
    });
}
export function stubParentMergeAudit(stepId) {
    return Promise.resolve({
        status: "verdict",
        verdict: "PASS",
        output: `## Parent merge audit (stub)\n\nStep: ${stepId}\n\nMERGE: PASS`,
        scope: "parent",
    });
}
export const defaultMergeAuditPorts = {
    runChildMergeAudit: stubChildMergeAudit,
    runParentMergeAudit: stubParentMergeAudit,
};
//# sourceMappingURL=merge-audit-stub.js.map