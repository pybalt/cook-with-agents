export type MergeVerdict = "PASS" | "FIX" | "ROLLBACK_RANK";
export type MergeAuditResult = {
    status: "verdict";
    verdict: MergeVerdict;
    scope: "child" | "parent";
    output: string;
} | {
    status: "invalid-output";
    scope: "child" | "parent";
    output: string;
} | {
    status: "transport-exhausted";
    scope: "child" | "parent";
};
export interface MergeAuditPorts {
    runChildMergeAudit(stepId: string): Promise<MergeAuditResult>;
    runParentMergeAudit(stepId: string): Promise<MergeAuditResult>;
}
export declare function parseMergeVerdict(text: string): MergeVerdict | null;
export declare function mergeAuditPassed(result: MergeAuditResult): boolean;
export declare function mergeAuditVerdictResult(verdict: MergeVerdict, scope: "child" | "parent", output: string): MergeAuditResult;
export declare function mergeAuditInvalidOutputResult(scope: "child" | "parent", output: string): MergeAuditResult;
export declare function mergeAuditTransportExhaustedResult(scope: "child" | "parent"): MergeAuditResult;
export declare function mergeAuditOutput(result: MergeAuditResult): string | undefined;
export declare function stubChildMergeAudit(stepId: string): Promise<MergeAuditResult>;
export declare function stubParentMergeAudit(stepId: string): Promise<MergeAuditResult>;
export declare const defaultMergeAuditPorts: MergeAuditPorts;
