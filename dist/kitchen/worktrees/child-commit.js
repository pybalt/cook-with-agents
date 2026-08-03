import { runGitBestEffort, runGitOrThrow, createProcessGitRunner } from "./git-runner.js";
export function commitWorktreeIfDirty(worktreePath, message, git = createProcessGitRunner()) {
    const status = runGitBestEffort(git, worktreePath, ["status", "--porcelain"]);
    if (status.stdout.trim() === "") {
        return false;
    }
    runGitOrThrow(git, worktreePath, ["add", "-A"]);
    runGitOrThrow(git, worktreePath, ["commit", "-m", message]);
    return true;
}
export function candidateRecoveryCommitMessage(stepId) {
    return "cook-recovery: candidate step " + stepId;
}
export function commitChildCandidateRecovery(childPath, stepId, git = createProcessGitRunner()) {
    return commitWorktreeIfDirty(childPath, candidateRecoveryCommitMessage(stepId), git);
}
export function commitChildWorktreeIfDirty(childPath, stepId, git = createProcessGitRunner()) {
    return commitWorktreeIfDirty(childPath, "cook: step " + stepId, git);
}
//# sourceMappingURL=child-commit.js.map