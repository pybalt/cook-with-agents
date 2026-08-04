export type MergeVerdict = "PASS" | "FIX" | "ROLLBACK_RANK";

export type MergeAuditResult =
  | { status: "verdict"; verdict: MergeVerdict; scope: "child" | "parent"; output: string }
  | { status: "invalid-output"; scope: "child" | "parent"; output: string }
  | { status: "transport-exhausted"; scope: "child" | "parent" };

export interface MergeAuditPorts {
  runChildMergeAudit(stepId: string): Promise<MergeAuditResult>;
  runParentMergeAudit(
    stepIds: readonly string[],
    childWorktreePaths?: Record<string, string>,
  ): Promise<MergeAuditResult>;
}

export function parseMergeVerdict(text: string): MergeVerdict | null {
  const matches = [...text.matchAll(/^\s*MERGE:\s*(PASS|FIX|ROLLBACK_RANK)\b/gim)];
  if (matches.length === 0) {
    return null;
  }
  return matches[matches.length - 1]![1]!.toUpperCase() as MergeVerdict;
}

export function mergeAuditPassed(result: MergeAuditResult): boolean {
  return result.status === "verdict" && result.verdict === "PASS";
}

export function mergeAuditVerdictResult(
  verdict: MergeVerdict,
  scope: "child" | "parent",
  output: string,
): MergeAuditResult {
  return { status: "verdict", verdict, scope, output };
}

export function mergeAuditInvalidOutputResult(
  scope: "child" | "parent",
  output: string,
): MergeAuditResult {
  return { status: "invalid-output", scope, output };
}

export function mergeAuditTransportExhaustedResult(
  scope: "child" | "parent",
): MergeAuditResult {
  return { status: "transport-exhausted", scope };
}

export function mergeAuditOutput(result: MergeAuditResult): string | undefined {
  return result.status === "transport-exhausted" ? undefined : result.output;
}

export function stubChildMergeAudit(stepId: string): Promise<MergeAuditResult> {
  return Promise.resolve({
    status: "verdict",
    verdict: "PASS",
    output: `## Child merge audit (stub)\n\nStep: ${stepId}\n\nMERGE: PASS`,
    scope: "child",
  });
}

export function stubParentMergeAudit(stepIds: readonly string[]): Promise<MergeAuditResult> {
  const label = stepIds.join(", ");
  return Promise.resolve({
    status: "verdict",
    verdict: "PASS",
    output: `## Parent merge audit (stub)\n\nSteps: ${label}\n\nMERGE: PASS`,
    scope: "parent",
  });
}

export const defaultMergeAuditPorts: MergeAuditPorts = {
  runChildMergeAudit: stubChildMergeAudit,
  runParentMergeAudit: stubParentMergeAudit,
};
