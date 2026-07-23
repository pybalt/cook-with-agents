export type MergeVerdict = "PASS" | "FIX" | "ROLLBACK_RANK";

export interface MergeAuditResult {
  verdict: MergeVerdict;
  output: string;
  parsed?: boolean;
  scope?: "child" | "parent";
}

export interface MergeAuditPorts {
  runChildMergeAudit(stepId: string): Promise<MergeAuditResult>;
  runParentMergeAudit(stepId: string): Promise<MergeAuditResult>;
}

export function parseMergeVerdict(text: string): MergeVerdict | null {
  const matches = [...text.matchAll(/^\s*MERGE:\s*(PASS|FIX|ROLLBACK_RANK)\b/gim)];
  if (matches.length === 0) {
    return null;
  }
  return matches[matches.length - 1]![1]!.toUpperCase() as MergeVerdict;
}

export function mergeAuditPassed(result: MergeAuditResult): boolean {
  return result.verdict === "PASS" && result.parsed !== false;
}

export function stubChildMergeAudit(stepId: string): Promise<MergeAuditResult> {
  return Promise.resolve({
    verdict: "PASS",
    output: `## Child merge audit (stub)\n\nStep: ${stepId}\n\nMERGE: PASS`,
    parsed: true,
    scope: "child",
  });
}

export function stubParentMergeAudit(stepId: string): Promise<MergeAuditResult> {
  return Promise.resolve({
    verdict: "PASS",
    output: `## Parent merge audit (stub)\n\nStep: ${stepId}\n\nMERGE: PASS`,
    parsed: true,
    scope: "parent",
  });
}

export const defaultMergeAuditPorts: MergeAuditPorts = {
  runChildMergeAudit: stubChildMergeAudit,
  runParentMergeAudit: stubParentMergeAudit,
};
