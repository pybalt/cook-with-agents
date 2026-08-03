import { candidateRecoveryCommitMessage } from "./child-commit.js";
import { type GitRunner } from "./git-runner.js";
export declare const HARNESS_COMMIT_PREFIXES: readonly ["child: sync before rebase", "parent: sync before merge"];
export declare function isHarnessCommitMessage(message: string): boolean;
export type CandidateClassifyResult = {
    kind: "reconciled";
    baselineSha: string;
    candidateSha: string;
    changedPaths: string[];
} | {
    kind: "reject";
    reason: string;
};
export declare function classifyChildCandidateAgainstParent(git: GitRunner, parentPath: string, parentBranch: string, childPath: string): CandidateClassifyResult;
export declare function deliverChildCandidate(git: GitRunner, parentPath: string, parentBranch: string, childPath: string, stepId: string, alreadyReconciled: boolean): CandidateClassifyResult;
export declare function formatCandidateRecoveryNote(stepId: string, result: CandidateClassifyResult & {
    kind: "reconciled";
}): string;
export declare function deliverChildCandidateWithDefaultGit(parentPath: string, parentBranch: string, childPath: string, stepId: string, alreadyReconciled: boolean): CandidateClassifyResult;
export { candidateRecoveryCommitMessage };
