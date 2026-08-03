import { commitChildCandidateRecovery, candidateRecoveryCommitMessage, } from "./child-commit.js";
import { createProcessGitRunner, runGitBestEffort, runGitOrThrow, } from "./git-runner.js";
export const HARNESS_COMMIT_PREFIXES = [
    "child: sync before rebase",
    "parent: sync before merge",
];
export function isHarnessCommitMessage(message) {
    const trimmed = message.trim();
    return HARNESS_COMMIT_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}
function revParse(git, cwd, ref) {
    return runGitOrThrow(git, cwd, ["rev-parse", ref]).stdout.trim();
}
function isWorktreeDirty(git, worktreePath) {
    return runGitBestEffort(git, worktreePath, ["status", "--porcelain"]).stdout.trim() !== "";
}
function listCommitMessagesAhead(git, childPath, parentBranch) {
    const range = parentBranch + "..HEAD";
    const result = runGitBestEffort(git, childPath, ["log", "--format=%s", range]);
    if (result.exitCode !== 0) {
        return [];
    }
    return result.stdout.split("\n").filter((line) => line.length > 0);
}
function listChangedPathsAgainstParent(git, childPath, parentBranch) {
    const paths = new Set();
    const committed = runGitBestEffort(git, childPath, ["diff", "--name-only", parentBranch, "HEAD"]);
    if (committed.exitCode === 0) {
        for (const line of committed.stdout.split("\n")) {
            if (line.length > 0) {
                paths.add(line);
            }
        }
    }
    if (isWorktreeDirty(git, childPath)) {
        const unstaged = runGitBestEffort(git, childPath, ["diff", "--name-only", parentBranch]);
        if (unstaged.exitCode === 0) {
            for (const line of unstaged.stdout.split("\n")) {
                if (line.length > 0) {
                    paths.add(line);
                }
            }
        }
    }
    return [...paths];
}
export function classifyChildCandidateAgainstParent(git, parentPath, parentBranch, childPath) {
    const baselineSha = revParse(git, parentPath, parentBranch);
    const candidateSha = revParse(git, childPath, "HEAD");
    const changedPaths = listChangedPathsAgainstParent(git, childPath, parentBranch);
    if (changedPaths.length === 0) {
        return { kind: "reject", reason: "empty diff against parent" };
    }
    const commitsAhead = listCommitMessagesAhead(git, childPath, parentBranch);
    if (commitsAhead.length > 0 &&
        commitsAhead.every((message) => isHarnessCommitMessage(message))) {
        return { kind: "reject", reason: "harness-only commit history" };
    }
    return {
        kind: "reconciled",
        baselineSha,
        candidateSha,
        changedPaths,
    };
}
export function deliverChildCandidate(git, parentPath, parentBranch, childPath, stepId, alreadyReconciled) {
    if (isWorktreeDirty(git, childPath)) {
        if (!alreadyReconciled) {
            commitChildCandidateRecovery(childPath, stepId, git);
        }
    }
    return classifyChildCandidateAgainstParent(git, parentPath, parentBranch, childPath);
}
export function formatCandidateRecoveryNote(stepId, result) {
    return [
        "Candidate reconcile for step " + stepId,
        "baseline=" + result.baselineSha,
        "candidate=" + result.candidateSha,
        "paths=" + result.changedPaths.join(","),
    ].join("; ");
}
export function deliverChildCandidateWithDefaultGit(parentPath, parentBranch, childPath, stepId, alreadyReconciled) {
    return deliverChildCandidate(createProcessGitRunner(), parentPath, parentBranch, childPath, stepId, alreadyReconciled);
}
export { candidateRecoveryCommitMessage };
//# sourceMappingURL=candidate-delivery.js.map