export type MergeVerdict = "PASS" | "FIX" | "ROLLBACK_RANK";

export interface MergeAuditResult {
  verdict: MergeVerdict;
  output: string;
}

export function parseMergeVerdict(text: string): MergeVerdict | null {
  const matches = [...text.matchAll(/^\s*MERGE:\s*(PASS|FIX|ROLLBACK_RANK)\b/gim)];
  if (matches.length === 0) {
    return null;
  }
  return matches[matches.length - 1]![1]!.toUpperCase() as MergeVerdict;
}

export function mergeAuditPassed(result: MergeAuditResult): boolean {
  return result.verdict === "PASS";
}

export function stubChildMergeAudit(stepId: string): MergeAuditResult {
  return {
    verdict: "PASS",
    output: `## Child merge audit (stub)\n\nStep: ${stepId}\n\nMERGE: PASS`,
  };
}

export function stubParentMergeAudit(stepId: string): MergeAuditResult {
  return {
    verdict: "PASS",
    output: `## Parent merge audit (stub)\n\nStep: ${stepId}\n\nMERGE: PASS`,
  };
}
